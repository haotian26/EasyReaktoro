"""Cross-session project discovery is explicit, read-only and non-executing."""
import json
from pathlib import Path
import tempfile
import unittest

from bridge.easyreaktoro_runtime.api import Simulation
from bridge.easyreaktoro_runtime.errors import BridgeError


class ProjectHistoryTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.history = self.root / "Simulations"
        self.history.mkdir()
        self.marker = self.root / "must-not-run"
        code = f"from pathlib import Path\nPath({str(self.marker)!r}).touch()"
        self.doc = dict(version=1, id="study-1", updated_at="2026-11-01",
                        config=dict(name="Cool", species=["Water"], project=dict(id="p", name="Nb Fluids")),
                        database=dict(kind="official", name="test", path="/unused"),
                        code_editor={"document": {"cells": [{"source": code}]}})
        self.settings = dict(format="easyreaktoro-simulation", schema_version=2,
                             config=self.doc["config"], code_editor=self.doc["code_editor"])
        self.path = self.history / "study-1.json"
        self.path.write_text(json.dumps(self.doc))

    def test_history_is_opt_in_one_level_and_never_treated_as_portable_settings(self):
        portable = self.root / "model.ersim.json"
        portable.write_text(json.dumps(self.settings))
        for name in ("Trash", "Results"):
            directory = self.history / name
            directory.mkdir()
            (directory / "study-1.json").write_text(json.dumps(self.doc))
            (directory / "junk.json").write_text("{")
        before = self.path.read_bytes()
        self.assertEqual(Simulation.find_projects(self.root, recursive=True)["history"], [])
        found = Simulation.find_projects(self.root, name=" Nb FLUIDS ", recursive=True, history_directory=self.history)
        self.assertEqual(found["unreadable"], [])
        self.assertEqual([r["type"] for r in found["settings"]], ["settings"])
        self.assertEqual(len(found["history"]), 1)
        row = found["history"][0]
        self.assertEqual((row["type"], row["id"], row["project"]["id"]), ("history", "study-1", "p"))
        self.assertEqual(row["updated_at"], self.doc["updated_at"])
        self.assertTrue(row["has_code_editor"])
        self.assertNotIn("path", row["database"])
        self.assertNotIn("code_editor", row)
        self.assertFalse(Simulation.find_projects(self.root, name="Nb", history_directory=self.history)["history"])
        self.assertEqual(before, self.path.read_bytes())
        with self.assertRaises(BridgeError):
            Simulation.load(row["path"], None)
        self.assertFalse(self.marker.exists())

    def test_rejects_corrupt_ids_and_links_and_ignores_unassigned_drafts(self):
        (self.history / "other.json").write_text(json.dumps(dict(self.doc, id="other", config={"species": []})))
        (self.history / "linked.json").symlink_to(self.path)
        (self.history / "damaged.json").write_text("[")
        (self.history / "aliased.json").write_text(json.dumps(self.doc))
        for change in (dict(version=True), dict(version=2), dict(updated_at=None), dict(id="../x"),
                       dict(config=[]), dict(config={"project": {"name": "Malformed"}}),
                       dict(database={"kind": "wrong"}), dict(config={**self.doc["config"], "species": ["A", "A"]})):
            with self.subTest(change=change):
                self.path.write_text(json.dumps({**self.doc, **change}))
                found = Simulation.find_projects(self.root, history_directory=self.history)
                self.assertEqual(found["history"], [])
                self.assertEqual(sorted(Path(p).name for p in found["unreadable"]),
                                 ["aliased.json", "damaged.json", "study-1.json"])
        shortcut = self.root / "shortcut"
        shortcut.symlink_to(self.history, target_is_directory=True)
        with self.assertRaises(ValueError):
            Simulation.find_projects(self.root, history_directory=shortcut)
        self.assertFalse(self.marker.exists())
