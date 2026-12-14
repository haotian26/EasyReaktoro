"""Indexed views must match committed records without rewriting user files."""
import base64
from contextlib import contextmanager
import copy
import gzip
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from bridge.easyreaktoro_runtime.errors import BridgeError
from bridge.easyreaktoro_runtime.simulation_index import PointIndex
from bridge.easyreaktoro_runtime.simulation_jobs import Jobs
from bridge.easyreaktoro_runtime.simulation_storage import explorer_payload, records
from tests.test_saved_results_readonly import make_result, contents, read_only


def encoded(rows):
    return b''.join((json.dumps(row, ensure_ascii=False)+'\n').encode() for row in rows)


@contextmanager
def count_decodes():
    loads = json.loads
    decoded = []
    def read(*args, **kwargs):
        value = loads(*args, **kwargs)
        if isinstance(value, dict) and 'summary' in value and 'species' in value:
            decoded.append(value['summary']['run_index'])
        return value
    with patch('json.loads', side_effect=read):
        yield decoded


class ResultIndexTests(unittest.TestCase):
    def manager(self):
        manager = Jobs(); self.addCleanup(manager.close); return manager

    def test_packaged_bridge_imports_without_access_to_the_source_checkout(self):
        repo = Path(__file__).resolve().parents[1]
        resources = json.loads((repo/'src-tauri/tauri.conf.json').read_text())['bundle']['resources']
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for source, destination in resources.items():
                target = root/destination; target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(repo/'src-tauri'/source, target)
            subprocess.run([sys.executable, '-B', '-c', 'from easyreaktoro_runtime.simulation_jobs import Jobs; Jobs().close()'],
                           cwd=root, env={**os.environ, 'PYTHONPATH': str(root/'bridge')},
                           check=True, capture_output=True, timeout=20)

    def test_paged_payloads_and_selected_species_match_sequential_reader(self):
        with tempfile.TemporaryDirectory() as directory:
            root = make_result(directory, count=6, total=6)
            rows = list(records(root))
            # Unequal and non-contiguous rounds, sparse IDs, UTF-8 names.
            for row, run_id, cycle in zip(rows, [2, 17, 30, 88, 91, 120], [1, 3, 3, 1, 3, 8]):
                row['summary'].update(run_index=run_id, **{'pass': cycle})
                row['species'][0].update(run_index=run_id, species='水 H₂O')
            (root/'points.ndjson').write_bytes(encoded(rows))
            before = contents(root); manager = self.manager()
            with read_only(root):
                job_id = manager.open_run(root)['job_id']
                with patch('bridge.easyreaktoro_runtime.simulation_jobs.PREVIEW_SPECIES_ROWS', 2):
                    for cycle, start, page in [(None, 0, 1), (1, 0, 1), (3, 0, 1), (3, 2, 2), (8, 0, 1)]:
                        reply = manager.explorer(job_id, cycle, page)
                        if cycle is None:
                            self.assertTrue(reply['choose_cycle']); continue
                        actual = json.loads(gzip.decompress(base64.b64decode(reply['data'])))
                        self.assertEqual(actual, explorer_payload(root.resolve(), cycle, start, start+2))
                    self.assertEqual(manager.locate_point(job_id, 91), {'cycle': 3, 'page': 2, 'run_index': 91})
                    for invalid in (-1, True, '91', 92):
                        with self.assertRaises(BridgeError): manager.locate_point(job_id, invalid)
                all_rows = manager.result(job_id, species=['水 H₂O'])
                self.assertEqual(all_rows['summary'], [r['summary'] for r in rows])
                self.assertEqual(all_rows['species'], [r['species'][0] for r in rows])
                self.assertEqual(manager.result(job_id, run_index=91)['species'], rows[4]['species'])
                self.assertEqual(all_rows['metadata']['process_balance'], rows[-1]['process_balance'])
                # Callers cannot mutate the summary or balance cache by editing a response.
                all_rows['summary'][0]['pH'] = -100
                all_rows['metadata']['process_balance'].clear()
                fresh = manager.result(job_id)
                self.assertEqual(fresh['summary'][0], rows[0]['summary'])
                self.assertEqual(fresh['metadata']['process_balance'], rows[-1]['process_balance'])
            self.assertEqual(contents(root), before)

    def test_repeated_preview_details_and_bookmarks_do_not_scan_other_points(self):
        with tempfile.TemporaryDirectory() as directory:
            root = make_result(directory, count=100, total=100)
            manager = self.manager(); job_id = manager.open_run(root)['job_id']
            with patch('bridge.easyreaktoro_runtime.simulation_jobs.PREVIEW_SPECIES_ROWS', 2), count_decodes() as decoded:
                manager.explorer(job_id, 1, 50)
                self.assertEqual(decoded, [98, 99])
                decoded.clear()
                manager.locate_point(job_id, 99); manager.result(job_id)
                self.assertEqual(decoded, [])
                manager.result(job_id, run_index=99)
                self.assertEqual(decoded, [99])

    def test_live_append_reads_only_new_records_and_waits_for_complete_utf8_line(self):
        with tempfile.TemporaryDirectory() as directory:
            root = make_result(directory, count=2)
            rows = list(records(root)); path = root/'points.ndjson'
            next_row = copy.deepcopy(rows[1]); next_row['summary'].update(run_index=40, **{'pass': 2})
            next_row['species'][0]['species'] = '水'
            extra = encoded([next_row]); split = extra.index('水'.encode())+1
            index = PointIndex(root)
            with index.read(append_only=True) as points: self.assertEqual(len(points.summary), 2)
            with path.open('ab') as stream: stream.write(extra[:split])
            with count_decodes() as decoded, index.read(append_only=True) as points:
                self.assertEqual(len(points.summary), 2); self.assertEqual(decoded, [])
            with path.open('ab') as stream: stream.write(extra[split:])
            with count_decodes() as decoded, index.read(append_only=True) as points:
                self.assertEqual(decoded, [40]); self.assertEqual(points.cycle_counts, {1: 2, 2: 1})
                self.assertEqual(points.locate(40, 1), {'cycle': 2, 'page': 1, 'run_index': 40})
                self.assertEqual(list(points.records(2)), [next_row])

    def test_cached_file_changes_rebuild_and_do_not_serve_removed_or_edited_points(self):
        for change in ('truncate', 'same size edit', 'replace', 'delete', 'rewrite and grow'):
            with self.subTest(change=change), tempfile.TemporaryDirectory() as directory:
                root = make_result(directory, count=2); path = root/'points.ndjson'
                rows = list(records(root)); index = PointIndex(root)
                with index.read() as points: self.assertEqual(len(points.summary), 2)
                if change == 'truncate': path.write_bytes(encoded(rows[:1]))
                elif change == 'same size edit':
                    stamp = path.stat(); data = path.read_bytes().replace(b'"pH": 7.0', b'"pH": 8.0')
                    self.assertNotEqual(data, path.read_bytes()); path.write_bytes(data)
                    os.utime(path, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
                elif change == 'replace':
                    rows[0]['summary']['run_index'] = 42
                    replacement = root/'replacement'; replacement.write_bytes(encoded(rows)); replacement.replace(path)
                elif change == 'delete': path.unlink()
                else:
                    rows[0]['summary']['run_index'] = 42
                    path.write_bytes(encoded(rows + [rows[-1]]))
                with index.read() as points:
                    expected = list(records(root))
                    self.assertEqual(points.summary, [r['summary'] for r in expected])
                    self.assertEqual(list(points.records()), expected)
                if change == 'delete':
                    path.write_bytes(encoded(rows))
                    with index.read() as points: self.assertEqual(list(points.records()), rows)

    def test_atomic_replacement_cannot_mix_cached_offsets_with_new_file(self):
        with tempfile.TemporaryDirectory() as directory:
            root = make_result(directory); rows = list(records(root)); index = PointIndex(root)
            with index.read() as old:
                replacement = root/'replacement'; replacement.write_bytes(encoded(rows[:1])); replacement.replace(root/'points.ndjson')
                self.assertEqual(list(old.records()), rows)
            with index.read() as new: self.assertEqual(list(new.records()), rows[:1])

    def test_corrupt_tail_is_not_skipped_and_can_be_repaired_without_cached_ghosts(self):
        for tail in (b'{"torn":', b'{"torn":}\n', b'{"text":"\xe4\xb8', b'{"text":"\xff"}\n'):
            with self.subTest(tail=tail), tempfile.TemporaryDirectory() as directory:
                root = make_result(directory, count=1, tail=tail); index = PointIndex(root)
                with index.read() as points: self.assertEqual(len(points.summary), 1)
                row = list(records(root))[0]; row['summary']['run_index'] = 2
                with (root/'points.ndjson').open('ab') as stream: stream.write(encoded([row]))
                with index.read(append_only=True) as points: self.assertEqual(len(points.summary), 1)
                (root/'points.ndjson').write_bytes(encoded([row]))
                with index.read() as points: self.assertEqual(points.summary, [row['summary']])


if __name__ == '__main__': unittest.main()
