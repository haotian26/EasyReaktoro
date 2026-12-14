"""Review and save boundaries. All files here are disposable SQLite databases."""
from copy import deepcopy
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest

from bridge.easyreaktoro_runtime.api import Database
from bridge.easyreaktoro_runtime import repository as repo
from bridge.easyreaktoro_runtime.errors import BridgeError
from bridge.easyreaktoro_runtime.service import Service
from bridge.easyreaktoro_runtime.database_versions import VersionStore


def sample(name, **changes):
    return repo.normalize_species(dict({"name":name,"formula":"H2O","composition":{"H":2,"O":1},
        "charge":0,"state":"Aqueous","model":{"type":"extended-maier-kelley",
        "parameters":{"G298":-1000,"H298":-900,"S298":.3,"a":2,"b":.001,"c":5,"V":1e-5}}}, **changes))


class MaintenanceTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "target.rtdb"
        self.source = Path(temp.name) / "source.rtdb"
        self.versions = Path(temp.name) / "snapshots"
        self.s = Service()
        self.addCleanup(self.s.simulation_jobs.close)
        refs = [{"raw":"Example (2000)", "doi":"https://doi.org/10.1111/XYZ", "local_key":123},
                {"kind":"species-reference-token","raw":"ref. 2"}]
        repo.create(str(self.path), "Target", records=[
            sample("A", references=refs, provenance={"source":{"native":True}}),
            sample("B", references=[{"raw":"Example (2000)", "doi":"10.1111/xyz"}], dependencies=["A"]),
            sample("C", references=[{"raw":"Another spelling", "doi":"10.1111/xyz"}], dependencies=["B"])])
        self.h = self.s.handle(self.s.open_rtdb(str(self.path))["handle_id"])
        self.a,self.b,self.c = [x["id"] for x in self.h["records"]]
        self.start = self.path.read_bytes()

    def call(self, action, **data):
        return self.s.dispatch(dict(handle_id=self.h["id"], op="rtdb.maintain",
            backups_root=str(self.versions), payload=dict(action=action,**data)))

    def save(self):
        self.s.save(self.h, backups_root=str(self.versions))

    def apply(self, review):
        self.assertIn("token",review)
        return self.call("apply",token=review["token"])

    def source_db(self, records):
        repo.create(str(self.source),"Other",records=records)
        return self.call("compare",path=str(self.source))

    def merge(self,names,revision=None):
        return self.call("preview",kind="merge",path=str(self.source),names=names,revision=revision or repo.revision(self.source))

    def first(self):
        return VersionStore(self.versions,self.path).listing()["entries"][0]["id"]

    def test_linked_variants_and_structured_source_survive_roundtrip(self):
        refs = self.call("references")["items"]
        self.assertEqual(len(refs),2)
        self.assertEqual([r["variants"] for r in refs],[2,2])
        self.assertEqual(Database(self.path).references(),refs)
        args = dict(kind="bulk",operation="correct",ids=[self.a,self.b],reference=refs[0]["id"],text="Corrected",doi="doi:10.1111/xyz")
        before = deepcopy(self.h["records"])
        preview = self.call("preview",**args)
        self.assertEqual(self.h["records"],before)
        self.assertEqual(len(preview["changes"]),2)
        self.assertFalse(preview["calculations"])
        self.apply(preview)
        self.assertEqual(self.h["records"][2],before[2])
        self.apply(self.call("preview",kind="bulk",operation="source",value="Study",ids=[self.a]))
        self.assertEqual(self.path.read_bytes(),self.start)
        self.save()
        db=Database(self.path)
        record=db.inspect("A")["record"]
        self.assertEqual(record["provenance"],{"source":{"native":True},"display_source":"Study"})
        self.assertEqual(record["references"][0]["local_key"],123)
        self.assertEqual(record["references"][1],before[0]["references"][1])
        self.assertEqual([r["action"] for r in db.history("B")][:1],["species.bulk.correct"])
        self.assertEqual(db.history("A")[1]["fields"][0]["before"],"https://doi.org/10.1111/XYZ")
        self.assertIn("modified",self.h["_species_dates"][self.b])
        with sqlite3.connect(self.path) as con:
            self.assertEqual(con.execute("PRAGMA integrity_check").fetchone(),("ok",))
            self.assertEqual(con.execute("PRAGMA foreign_key_check").fetchall(),[])

    def test_invalid_selection_duplicate_missing_and_bad_doi(self):
        for bad in ([],[self.a,self.a],[self.a,"gone"]):
            with self.assertRaises(BridgeError):self.call("preview",kind="bulk",operation="tag",value="Q",ids=bad)
        for text,doi in (("",""),("Reference not found",""),("Hello","bad")):
            with self.assertRaises(BridgeError):self.call("preview",kind="bulk",operation="cite",text=text,doi=doi,ids=[self.a])
        ref=self.call("references")["items"][0]
        with self.assertRaises(BridgeError):self.call("preview",kind="bulk",operation="unlink",ids=[self.b,self.c],reference=ref["id"])
        self.assertFalse(self.h["dirty"])

    def test_unlink_only_selected_and_no_duplicate_on_reuse(self):
        ref=self.call("references")["items"][0]
        args=dict(kind="bulk",operation="cite",text=ref["text"],doi=ref["doi"],ids=[self.a,self.b])
        self.assertNotIn("token",self.call("preview",**args))
        self.apply(self.call("preview",kind="bulk",operation="unlink",ids=[self.a],reference=ref["id"]))
        self.assertEqual(len(self.h["records"][0]["references"]),1)
        self.assertEqual(self.h["records"][1]["references"][0]["raw"],"Example (2000)")
        self.apply(self.call("preview",**args))
        self.assertEqual(len(self.h["records"][0]["references"]),2)

    def test_token_replay_other_workspace_and_changed_target(self):
        p=self.call("preview",kind="bulk",operation="tag",ids=[self.a],value="alpha")
        self.apply(p)
        with self.assertRaises(BridgeError):self.apply(p)
        p=self.call("preview",kind="bulk",operation="untag",ids=[self.a],value="alpha")
        self.s.mutate_species(self.h,"update",dict(species_id=self.b,species={"notes":"concurrent"}))
        with self.assertRaises(BridgeError):self.apply(p)
        self.assertEqual(self.h["records"][0]["tags"],["alpha"])
        p=self.call("preview",kind="bulk",operation="tag",ids=[self.a],value="beta")
        self.path.rename(self.source)
        with self.assertRaises(BridgeError):self.apply(p)

    def test_dependencies_and_impact_must_be_explicit(self):
        incoming=sample("A")
        incoming["model"]["parameters"]["G298"]=-990
        report=self.source_db([incoming,sample("D",dependencies=["E"]),sample("E",dependencies=["A"])])
        self.assertEqual([r["kind"] for r in report["items"]],["conflict","local","local","new","new"])
        self.assertEqual(self.merge(["D"])["blocked"],["A"])
        preview=self.merge(["D","A"])
        self.assertEqual(preview["automatic"],["E"])
        self.assertEqual(preview["impacted"],["B","C","D","E"])
        self.assertEqual(preview["calculations"],["A"])
        self.assertEqual(Database(self.path).differences(self.source)["items"],report["items"])
        fields=Database(self.path).differences(self.source,name="A")["fields"]
        self.assertIn({"field":["model","parameters","G298"],"before":-1000,"after":-990,"unit":"J/mol"},fields)
        untouched=deepcopy(self.h["records"][1:]);origin=self.source.read_bytes()
        self.apply(preview)
        self.assertEqual(self.h["records"][1:3],untouched)
        self.assertEqual(self.h["records"][0]["id"],self.a)
        self.save()
        self.assertEqual(self.source.read_bytes(),origin)
        self.assertEqual(Database(self.path).history("A")[0]["source_revision"],report["revision"])
        self.assertNotIn(str(self.source).encode(), self.path.read_bytes())
        self.assertEqual(len(Database(self.path).search()),5)

    def test_external_replacement_refuses_approved_merge(self):
        report=self.source_db([sample("Z")])
        preview=self.merge(["Z"])
        self.source.rename(self.source.with_suffix(".old"))
        self.source_db([sample("Y")])
        with self.assertRaises(BridgeError):self.apply(preview)
        with self.assertRaises(BridgeError):self.merge(["Y"],report["revision"])
        self.assertFalse(self.h["dirty"])

    def test_same_name_different_charge_or_renamed_id_blocked(self):
        report=self.source_db([sample("A",charge=1),sample("X",id=self.b)])
        types={r["name"]:r["kind"] for r in report["items"]}
        self.assertEqual((types["A"],types["X"]),("identity","renamed"))
        for name in ("A","X","C"):
            with self.assertRaises(BridgeError):self.merge([name])
        with self.assertRaises(BridgeError):self.call("compare",path=str(self.path))

    def test_metadata_merge_is_additive_and_idempotent(self):
        self.source_db([sample("A",references=[{"raw":"Other"}],notes="New")])
        self.apply(self.merge(["A"]))
        row=self.h["records"][0]
        self.assertEqual(len(row["references"]),3)
        self.assertEqual(row["notes"],"New")
        self.assertNotIn("token",self.merge(["A"]))

    def test_invalid_incoming_or_incomplete_sources(self):
        self.source_db([sample("D",dependencies=["B"]),sample("E",dependencies=["F"]),sample("F",dependencies=["E"])])
        self.assertEqual(self.merge(["D"])["missing"],["B"])
        self.assertNotIn("token",self.merge(["E"]))
        self.assertFalse(self.h["dirty"])

    def test_rename_restore_repairs_links_and_preserves_other_edits(self):
        self.s.mutate_species(self.h,"update",dict(species_id=self.a,species={"name":"X"}))
        self.save()
        self.s.mutate_species(self.h,"update",dict(species_id=self.c,species={"notes":"retained"}))
        v=self.first()
        preview=self.call("preview",kind="restore",version_id=v,species_id=self.a)
        self.assertEqual(preview["updated"],2)
        self.apply(preview)
        self.save()
        db=Database(self.path)
        self.assertEqual(db.inspect("B")["record"]["dependencies"],["A"])
        self.assertEqual(db.inspect("C")["record"]["notes"],"retained")
        self.assertEqual(db.history("A")[0]["action"],"species.restore")
        self.assertEqual(db.history("A")[1]["fields"][0]["after"],"X")

    def test_deleted_record_recovery_and_changed_parent(self):
        self.s.mutate_species(self.h,"delete",dict(species_id=self.c))
        self.save()
        v=self.first()
        self.apply(self.call("preview",kind="restore",version_id=v,species_id=self.c))
        self.assertEqual(self.h["records"][-1]["id"],self.c)
        self.h["records"][0]["model"]["parameters"]["G298"]=-1122
        self.assertEqual(self.call("preview",kind="restore",version_id=v,species_id=self.c)["incompatible"],["A"])

    def test_restore_rechecks_snapshot_and_database_identity(self):
        self.s.mutate_species(self.h,"update",dict(species_id=self.a,species={"notes":"changed"}))
        self.save()
        store=VersionStore(self.versions,self.path)
        v=self.first()
        self.h["meta"]["id"]="different"
        with self.assertRaises(BridgeError):self.call("preview",kind="restore",version_id=v,species_id=self.a)
        self.h["meta"]["id"]=store.entry(v)["database_id"]
        preview=self.call("preview",kind="restore",version_id=v,species_id=self.a)
        Path(store.entry(v)["path"]).write_bytes(b"tampered")
        with self.assertRaises(BridgeError):self.apply(preview)
        self.assertFalse(self.h["dirty"])

    def test_doi_only_keeps_distinct_roles_and_structured_citations(self):
        from bridge.easyreaktoro_runtime.maintenance import bulk, bibliography
        row = sample("D", references=[
            {"authors": "Example", "title": "Measurements", "year": 2001,
             "doi": "10.1111/xyz", "role": role} for role in ["data", "method"]])
        link = bibliography([row])[0]
        rows, _ = bulk([row], dict(operation="correct", ids=[row["id"]], reference=link["id"],
                                    text=link["text"], doi="10.1111/other"))
        self.assertEqual(rows[0]["references"], [{**r, "doi": "10.1111/other"} for r in row["references"]])
        self.assertEqual(len(bibliography(rows)), 1)

    def test_merge_details_not_duplicated_in_audit_and_legacy_import_blocked(self):
        self.source_db([sample("D")])
        with self.assertRaises(BridgeError):
            self.s.import_preview(self.h, {"path": str(self.source)})
        preview = self.merge(["D"])
        addition, = preview["changes"]
        self.assertEqual((addition["formula"], addition["state"]), ("H2O", "Aqueous"))
        self.assertTrue(any(f["field"] == ["model"] for f in addition["fields"]))
        self.apply(preview)
        self.assertNotIn("fields", self.h["pending_audit"][-1]["record_changes"][0])

    def test_invalid_native_record_cannot_be_merged(self):
        from bridge.easyreaktoro_runtime import models
        if models.reaktoro is None:
            self.skipTest("Reaktoro is required for model loading")
        self.source_db([sample("D", model={"type":"reaktoro-native","parameters_yaml":"NoSuchModel: {}"})])
        review = self.merge(["D"])
        self.assertNotIn("token", review)
        self.assertEqual(review["issues"][0]["code"], "MODEL_LOAD")
        self.assertFalse(self.h["dirty"])
