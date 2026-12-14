"""In-memory offsets for read-only, committed result snapshots.

Only summaries and offsets are cached, never the large species tables. A view
keeps its file descriptor open so an atomic file replacement cannot mix records
from one file with offsets from another.
"""
from __future__ import annotations
from contextlib import contextmanager
import copy
import json
import os
from pathlib import Path


class _Snapshot:
    def __init__(self):
        self.offsets = []
        self.summary = []
        self.cycles = {}
        self.locations = {}
        self.run_positions = {}
        self.process_balance = []
        self.committed = 0

    def extend(self):
        snapshot = copy.copy(self)
        snapshot.offsets = self.offsets.copy()
        snapshot.summary = self.summary.copy()
        snapshot.cycles = {key: positions.copy() for key, positions in self.cycles.items()}
        snapshot.locations = self.locations.copy()
        snapshot.run_positions = self.run_positions.copy()
        return snapshot

    def scan(self, stream, size):
        stream.seek(self.committed)
        while stream.tell() < size:
            offset = stream.tell()
            line = stream.readline(size - offset)
            if not line.endswith(b'\n'):
                break
            try:
                record = json.loads(line.decode('utf-8'))
            except (json.JSONDecodeError, UnicodeDecodeError):
                break
            row = record['summary']
            cycle, run_index = row['pass'], row['run_index']
            positions = self.cycles.setdefault(cycle, [])
            position = len(self.summary)
            # Match sequential lookup even for imported files with duplicate IDs.
            self.locations.setdefault(run_index, (cycle, len(positions)))
            self.run_positions[run_index] = position
            positions.append(position)
            self.summary.append(row)
            self.offsets.append((offset, len(line)))
            self.process_balance = record.get('process_balance', [])
            self.committed = stream.tell()


class IndexedPoints:
    def __init__(self, snapshot, stream):
        self.snapshot, self.stream = snapshot, stream

    @property
    def summary(self):
        return self.snapshot.summary

    @property
    def cycle_counts(self):
        return {cycle: len(positions) for cycle, positions in self.snapshot.cycles.items()}

    @property
    def process_balance(self):
        return self.snapshot.process_balance

    def record(self, position):
        offset, size = self.snapshot.offsets[position]
        self.stream.seek(offset)
        return json.loads(self.stream.read(size).decode('utf-8'))

    def records(self, cycle=None, start=0, stop=None):
        positions = range(len(self.summary)) if cycle is None else self.snapshot.cycles.get(cycle, [])
        for position in positions[start:stop]:
            yield self.record(position)

    def species(self, run_index):
        position = self.snapshot.run_positions.get(run_index)
        return [] if position is None else self.record(position)['species']

    def locate(self, run_index, per_page):
        location = self.snapshot.locations.get(run_index)
        if location is not None:
            cycle, offset = location
            return {'cycle': cycle, 'page': offset // per_page + 1, 'run_index': run_index}


class PointIndex:
    def __init__(self, root):
        self.root = Path(root)
        self._stamp = None
        self._snapshot = _Snapshot()

    @contextmanager
    def read(self, append_only=False):
        try:
            stream = (self.root/'points.ndjson').open('rb')
        except FileNotFoundError:
            self._stamp, self._snapshot = None, _Snapshot()
            yield IndexedPoints(self._snapshot, None)
            return
        with stream:
            stat = os.fstat(stream.fileno())
            stamp = (stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns)
            if stamp != self._stamp:
                # Only our live worker promises append-only writes. Saved files
                # can be edited externally, so any change rebuilds their index.
                extend = (append_only and self._stamp is not None
                          and stamp[:2] == self._stamp[:2] and stamp[2] > self._stamp[2])
                snapshot = self._snapshot.extend() if extend else _Snapshot()
                snapshot.scan(stream, stat.st_size)
                self._stamp, self._snapshot = stamp, snapshot
            yield IndexedPoints(self._snapshot, stream)
