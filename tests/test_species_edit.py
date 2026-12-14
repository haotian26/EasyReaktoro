"""Synthetic records exercise the same RTDB read/edit/save/load path as the app."""
import copy
import json
import math
from pathlib import Path
import tempfile
import unittest

from bridge.easyreaktoro_runtime import models, repository
from bridge.easyreaktoro_runtime.errors import BridgeError
from bridge.easyreaktoro_runtime.service import Service, reaktoro


def species(name):
    return repository.normalize_species({
        "name":name, "formula":"H2O", "state":"Aqueous", "composition":{"H":2,"O":1},
        "model":{"type":"reaktoro-native","native_type":"Constant","parameters_yaml":"Constant: {G0: -300}",
                 "parameters":{"Constant":{"G0":-300}}},
        "provenance":{"source":"Study", "source_species":"W", "water_count":2, "source_sha256":"private-key"},
    })


class Editing(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name)/"test.rtdb"
        a, b = species("W"), species("X")
        a["provenance"] = {}
        b["model"] = {"type":"converted-standard-state", "version":"1", "kind":"mrb",
                      "parameters":{"pK0":4.2,"Azz":0.8,"Bzz":120,"Code":"unchanged"},
                      "reference_evaluators":{"W":"water-hgk-reference-v1"}, "auxiliary_reactants":[]}
        b["dependencies"] = ["W"]
        b["reaction"] = {"reactants":{"W":1}}
        repository.create(str(self.path), "test", records=[a, b])
        self.s = Service()
        self.addCleanup(self.s.simulation_jobs.close)
        self.open()

    def open(self):
        self.h = self.s.handle(self.s.open_rtdb(str(self.path))["handle_id"])

    def details(self, name):
        return self.s.dispatch({"op":"species.details","handle_id":self.h["id"],"name":name})

    def edit(self, name, **changes):
        return self.s.mutate_species(self.h, "update", {"name":name,"species":changes})

    def test_dates_survive_rename_save_reopen_and_noop(self):
        old = self.details("X")
        self.assertTrue(old["species_dates"]["batch"])
        self.assertNotIn("modified",old["species_dates"])
        self.assertTrue(self.edit("X",notes="")["unchanged"])
        self.assertFalse(self.h["dirty"])
        self.edit("X",provenance={"source":""})
        self.s.save(self.h)
        first = self.details("X")
        self.assertTrue(first["species_dates"]["modified"])
        self.assertNotIn("modified",self.details("W")["species_dates"])
        self.assertEqual(first["provenance"],{**old["provenance"],"source":""})
        self.s.save(self.h)
        self.open()
        self.assertEqual(first["species_dates"],self.details("X")["species_dates"])
        self.s.mutate_species(self.h,"update",{"name":"W","species":{"name":"Water"}})
        self.s.save(self.h)
        self.open()
        after = self.details("X")
        self.assertEqual(after["provenance"]["source_species"],"Water")
        self.assertEqual(after["model"]["reference_evaluators"],{"Water":"water-hgk-reference-v1"})
        self.assertEqual(after["reaction"]["reactants"],{"Water":1})
        self.assertEqual(self.details("Water")["species_dates"]["entered"],old["species_dates"]["entered"])

    def test_legacy_dates_follow_ids_and_unique_names(self):
        rows = [species("A"),species("B"),species("C")]
        events = [("conversion",'{"active":1}',"2020-01-01"),
                  ("species.create",json.dumps({"species_id":rows[1]["id"],"name":"B"}),"2020-01-02"),
                  ("add-data",'{"species":["C"]}',"2020-01-03"),
                  ("species.references.update",'{"species":["B"]}',"2020-01-04"),
                  ("save","{}","2020-02-02")]
        dates = repository.species_dates(rows, {"audit":events})
        self.assertEqual(dates[rows[0]["id"]],dict(batch=True,entered="2020-01-01"))
        self.assertEqual(dates[rows[1]["id"]],dict(batch=False,entered="2020-01-02",modified="2020-01-04"))
        self.assertEqual(dates[rows[2]["id"]]["entered"],"2020-01-03")
        self.assertFalse(repository.species_dates(rows, {"audit":events[:1]}))

    def test_edit_is_scoped_and_rejects_stale_or_invalid_inputs(self):
        original = copy.deepcopy(self.h["records"])
        for patch in ({"charge":1},{"reaction":{}},{"parameter_edits":{"Code":0}},
                      {"parameter_edits":{"Azz":True}},{"parameter_edits":{"Azz":float("inf")}},
                      {"parameter_edits":{"pK0":""}},{"fingerprint":"older"}):
            with self.assertRaises(BridgeError):
                self.edit("X",**patch)
        self.assertEqual(original,self.h["records"])
        self.assertFalse(self.h["dirty"])
        self.h["read_only"]=True
        with self.assertRaises(BridgeError):
            self.edit("X",parameter_edits={"pK0":0})

    def test_focused_pagination_respects_current_filters(self):
        rows=[species("E%03d"%i) for i in range(104)]
        self.h["records"]=rows
        args={"limit":100,"offset":0,"focus_id":rows[-1]["id"]}
        self.assertEqual(self.s.page(self.h,args)["offset"],100)
        page=self.s.page(self.h,{**args,"offset":100,"query":"E001"})
        self.assertEqual((page["offset"],page["total"]),(0,1))

    def test_import_uses_ids_without_local_path(self):
        path=self.path.parent/"personal-file.json"
        incoming=species("Z")
        incoming.pop("provenance")
        path.write_text(json.dumps({"records":[incoming]}))
        self.s.import_commit(self.h,{"path":str(path)})
        self.s.save(self.h)
        self.open()
        self.assertTrue(self.details("Z")["species_dates"]["batch"])
        self.assertNotIn(path.name.encode(),self.path.read_bytes())
        self.assertNotIn(str(path.parent).encode(),self.path.read_bytes())
        self.assertNotIn("modified",self.details("W")["species_dates"])

    @unittest.skipIf(reaktoro is None,"External Reaktoro required")
    def test_mrb_roundtrip_and_dissociation_units(self):
        before=self.details("X")
        self.assertEqual([f["name"] for f in before["editable_parameters"]],["pK0","Azz","Bzz"])
        self.edit("X",parameter_edits={"Bzz":0})
        self.s.save(self.h)
        self.open()
        after=self.details("X")
        self.assertEqual(after["model"]["parameters"],dict(before["model"]["parameters"],Bzz=0))
        for key in ("id","reaction","dependencies","provenance"):
            self.assertEqual(after[key],before[key])
        from bridge.easyreaktoro_runtime.converted_equations import water_standard_props, R, LN10
        points=[]
        for t,p in ((298.15,1e5),(423.15,2e7),(523.15,5e7),(623.15,1e8)):
            g=self.s.evaluate(self.h,{"name":"X","temperature_K":t,"pressure_Pa":p})["properties"]["G0"]
            pk=(float(water_standard_props(t,p).G0)-g)/(R*t*LN10)
            points.append(dict(temperature_K=t,pressure_Pa=p,value=pk))
        for unit,factor in (("pK",1),("logK",-1),("lnK",-math.log(10))):
            report=models.fit_mrb([{**row,"value":row["value"]*factor} for row in points],unit)
            for k,v in report["parameters"].items():
                self.assertAlmostEqual(v,after["model"]["parameters"][k],places=6)
            self.assertLess(report["rmse"],1e-9)

    @unittest.skipIf(reaktoro is None,"External Reaktoro required")
    def test_native_mirror_and_reload(self):
        self.edit("W",parameter_edits={"Constant / G0":-99})
        self.s.save(self.h)
        self.open()
        self.assertEqual(self.details("W")["model"]["parameters"]["Constant"]["G0"],-99)
        result=self.s.evaluate(self.h,{"name":"W","temperature_K":298.15,"pressure_Pa":1e5})
        self.assertAlmostEqual(result["properties"]["G0"],-99)
