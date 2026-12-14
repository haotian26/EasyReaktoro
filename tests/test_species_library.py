"""Database workspace checks use synthetic records and a disposable RTDB."""
from copy import deepcopy
from hashlib import sha256
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest

from bridge.easyreaktoro_runtime.api import Database
from bridge.easyreaktoro_runtime.errors import BridgeError
from bridge.easyreaktoro_runtime.references import display_references
from bridge.easyreaktoro_runtime.record_checks import record_issues
from bridge.easyreaktoro_runtime.service import Service
from bridge.easyreaktoro_runtime.species_search import search_records
from tests.test_quality import record, repository


class LibraryTests(unittest.TestCase):
    def test_filter_before_pagination_and_empty_group(self):
        service = Service()
        rows = [record(f"Test {i:03d}") for i in range(225)]
        handle = dict(records=rows,read_only=False)
        self.assertEqual(len(search_records(rows,{"query":"EMK"})),225)
        ids = [r["id"] for r in rows[40:205]]
        page = service.page(handle, dict(include_ids=ids, offset=300))
        self.assertEqual((page["offset"], page["total"]), (100, 165))
        self.assertEqual([r["id"] for r in page["items"]], ids[100:])
        self.assertEqual(service.page(handle, dict(include_ids=[], offset=100))["items"], [])
        self.assertEqual(service.page(handle, dict(include_ids=ids, query="Test 012"))["total"], 0)
        focus = service.page(handle, dict(include_ids=ids, focus_id=ids[-1]))
        self.assertEqual(focus["offset"], 100)

    def test_nonmutating_index_and_distinct_collection_keys(self):
        service = Service()
        a, b = record("A"), record("B", dependencies=["A"])
        handle = dict(id="x", path="one", kind="rtdb", dirty=False, records=[a,b],
                      meta={"id":"test"}, read_only=False, _species_dates={a["id"]:{"entered":"2025-01-01"}})
        before = deepcopy(handle)
        index = service.species_index(handle)
        self.assertEqual(before, handle)
        self.assertTrue(index["items"][0]["used"])
        self.assertTrue(index["items"][1]["requires"])
        self.assertFalse(index["items"][0]["unavailable"])
        unsupported=service.species_index(dict(handle,records=[record("L",state="Liquid")]))
        self.assertTrue(unsupported["items"][0]["unavailable"])
        self.assertEqual(index["items"][0]["dates"]["entered"], "2025-01-01")
        key = service.summary(handle)["collection_id"]
        self.assertEqual(key, service.summary(dict(handle,id="y",dirty=True))["collection_id"])
        self.assertNotEqual(key, service.summary(dict(handle,path="two"))["collection_id"])
        self.assertNotEqual(key, service.summary(dict(handle,meta={"id":"other"}))["collection_id"])

    def test_legacy_reference_is_searchable_but_not_rewritten(self):
        author = "Иванова Геохимия растворов"
        raw = author.encode("cp866").decode("latin-1")
        refs = [{"kind":"source-record","raw":raw}, {"raw":"Reference not found.\nReference not found"}]
        original = deepcopy(refs)
        view = display_references(refs)
        self.assertEqual(len(view),1)
        self.assertEqual(view[0]["raw"], author)
        self.assertEqual(view[0]["original_text"],raw)
        self.assertEqual(refs,original)
        self.assertEqual(display_references([{"raw":raw}]),[{"raw":raw}])
        data = [record("demo",references=refs)]
        self.assertEqual(search_records(data,{"query":"иванова"}),data)
        self.assertEqual(search_records(data,{"query":"reference not found"}),[])
        self.assertEqual(refs,original)

    def test_converted_reference_requires_correct_digest_stoichiometry_and_charge(self):
        try:
            import yaml  # noqa: F401
        except ImportError:
            self.skipTest("PyYAML unavailable")
        raw = 'Species:\n- Name: proton\n  Charge: 1\n  Elements: "1:H"\n'
        aux = dict(native_yaml=raw,snapshot_sha256=sha256(raw.encode()).hexdigest(),name="proton",coefficient=1)
        species = record("demo",charge=1,model={"type":"converted-standard-state","kind":"mrb",
            "parameters":{"pK0":1,"Azz":1,"Bzz":1},"auxiliary_reactants":[aux]})
        def codes():
            return {x["code"] for x in record_issues([species])}
        self.assertFalse(codes() & {"EXTERNAL_REFERENCE_INVALID","REACTION_UNBALANCED","REACTION_REQUIRED"})
        species["charge"]=0
        self.assertIn("REACTION_UNBALANCED",codes())
        species["charge"]=1
        species["model"]["auxiliary_reactants"][0]["coefficient"]=2
        self.assertIn("REACTION_UNBALANCED",codes())
        species["model"]["auxiliary_reactants"][0]["snapshot_sha256"]="wrong"
        self.assertIn("EXTERNAL_REFERENCE_INVALID",codes())

    def test_compare_in_order_and_isolate_failures(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)/"data.rtdb"
            repository.create(str(path),"test",records=[record("A"),record("B",valid_tp={"temperature_K":[300,400]})])
            initial = path.read_bytes()
            db = Database(path)
            trial = db.compare(["B","A"],temperature_c=25,pressure_bar=1)
            self.assertEqual([c["record"]["name"] for c in trial],["B","A"])
            self.assertEqual(trial[0]["error"]["code"], "TP_OUT_OF_RANGE")
            self.assertNotIn("evaluation",trial[0])
            self.assertEqual(trial[1]["evaluation"],db.evaluate("A",25,1))
            self.assertNotIn("evaluation",db.compare(["A","B"])[0])
            for arg in ("AB", ["A","A"], ["A","X"], []):
                with self.assertRaises(ValueError):
                    db.compare(arg)
            with self.assertRaises(ValueError):
                db.compare(["A","B"],temperature_c=25)
            with self.assertRaises(BridgeError):
                db.compare(["A","B"],temperature_c=25,pressure_bar=float("nan"))
            self.assertEqual(path.read_bytes(),initial)

    def test_bad_unrelated_model_cannot_poison_other_columns(self):
        from bridge.easyreaktoro_runtime.service import reaktoro
        if reaktoro is None:
            self.skipTest("External runtime absent")
        from tests.test_rtdb_loader import species
        a,b = species("solid A"),species("solid B")
        b["model"]["version"]="unsupported"
        service=Service()
        handle = dict(records=[a,b], kind="rtdb")
        args = dict(temperature_K=298.15,pressure_Pa=1e5)
        self.assertEqual(service.evaluate(handle,dict(args,name=a["name"]))["name"], "solid A")
        with self.assertRaises(BridgeError):
            service.evaluate(handle,dict(args,name=b["name"]))

    def test_nonfinite_property_never_becomes_zero(self):
        props=SimpleNamespace(G0=10,H0=float("nan"),V0=0)
        instance=SimpleNamespace(standardThermoProps=lambda *_:props)
        values=Service.thermo_result("A",instance,298.15,1e5)["properties"]
        self.assertIsNone(values["S0"])
        self.assertIsNone(values["H0"])
        self.assertEqual(values["V0"],0)
        props.G0=float("inf")
        with self.assertRaises(BridgeError):
            Service.thermo_result("A",instance,298.15,1e5)
