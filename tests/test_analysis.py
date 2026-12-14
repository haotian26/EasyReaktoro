"""Measurement, formation and project contracts. No personal RTDB required."""
from types import SimpleNamespace
from pathlib import Path
import tempfile
import unittest
from bridge.easyreaktoro_runtime import analysis, repository
from bridge.easyreaktoro_runtime.api import Database, Simulation
from bridge.easyreaktoro_runtime.errors import BridgeError


def sample(name, **changes):
    return repository.normalize_species(dict({"name":name, "formula":"H2O","composition":{"H":2,"O":1},
        "charge":0, "state":"Aqueous", "model":{"type":"extended-maier-kelley",
        "parameters":{"G298":-1000,"H298":-900,"S298":.3,"a":2,"b":.001,"c":5,"V":1e-5}}}, **changes))


class ResearchTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name)/"study.rtdb"
        repository.create(str(self.path), "Study", records=[
            sample("A",valid_tp={"temperature_K":[273.15,373.15]}),
            sample("B",reaction={"reactants":{"A":1}},dependencies=["A"]),
            sample("C",charge=1,reaction={"reactants":{"A":1}},dependencies=["A"])])
        self.db = Database(self.path)
        self.addCleanup(self.db._service.simulation_jobs.close)
        self.grid=dict(property="G0", axis="temperature_c", start=120, stop=0, fixed=2, count=3)

    def test_grid_and_exact_measurement(self):
        y = self.db.evaluate("A", 12.25, 2)["properties"]["G0"]
        result = self.db.curve(["A","B"],**self.grid, observations=[(12.25,y+1),(12.25,y-3),(150,y)], target="A")
        a, b = result["series"]
        self.assertEqual([p["x"] for p in a["points"]],[120,60,0])
        self.assertIsNone(a["points"][0]["value"])
        self.assertIsNotNone(b["points"][0]["value"])
        self.assertEqual(result["statistics"]["matched"],2)
        self.assertEqual(result["statistics"]["unmatched"],1)
        self.assertEqual(result["statistics"]["bias"],1)
        self.assertEqual(result["statistics"]["mae"],2)
        self.assertAlmostEqual(result["statistics"]["rmse"],5**.5)
        self.assertEqual(result["comparisons"][0]["predicted"],y)
        result = self.db.curve("A",property="V0",axis="pressure_bar",start=1,stop=5,fixed=0,count=2)
        self.assertEqual(result["series"][0]["points"][1]["value"],self.db.evaluate("A",0,5)["properties"]["V0"])

    def test_formation_requires_charge_and_mass_balance(self):
        result=self.db.curve(["A","B","C"],**{**self.grid,"property":"logK"})
        a,b,c = result["series"]
        self.assertTrue(all("error" in p for p in a["points"]+c["points"]))
        self.assertEqual(b["reaction"],"A → B")
        self.assertAlmostEqual(b["points"][-1]["value"],0)
        self.assertIsNone(b["points"][0]["value"])

    def test_differentiation_at_limits(self):
        def evaluate(_,t,p):
            self.assertTrue(270<=t<=290 and p==2e5)
            return {"G0":t*t+3, "H0":42}
        for t, method in [(270,"forward"),(275,"central"),(290,"backward")]:
            value, actual=analysis.property_value(evaluate,{"valid_tp":{"temperature_K":[270,290]}},{},"S0",t,2e5)
            self.assertAlmostEqual(value,-2*t,5)
            self.assertEqual(actual,method)

    def test_malformed_input_and_revision_change(self):
        for options in ({"start":0},{"count":1},{"count":202},{"count":True},{"fixed":0},{"stop":-280},
                        {"observations":[[0,None]]},{"observations":[[25,1]]*301},{"property":"invalid"}):
            with self.subTest(opts=options), self.assertRaises((BridgeError,ValueError)):
                self.db.curve("A",**{**self.grid,**options})
        with self.assertRaises(BridgeError):
            self.db.curve(["A","B"],**self.grid,observations=[[25,1]])
        self.path.rename(self.path.with_suffix(".moved"))
        with self.assertRaises(RuntimeError):
            self.db.curve("A",**self.grid)

    def test_migration_only_supplies_a_name_when_the_material_is_new(self):
        from bridge.easyreaktoro_runtime.simulation_process import migrate_config
        old = dict(name="Basic Sample Template", mode="closed_path", template_source={"name":"source"})
        cfg=migrate_config(old)
        self.assertEqual(cfg["name"],old["name"])
        self.assertEqual(cfg["materials"][0]["name"],"Composition 1")
        cfg["materials"][0]["name"]="初始盐水"
        self.assertEqual(migrate_config(cfg)["materials"][0]["name"],"初始盐水")

    def test_project_is_optional_independent_and_bounded(self):
        self.assertIsNone(analysis.project_info(None))
        for value in ({},{"id":"a","name":" "},{"id":"a","name":"X","code":"test"},
                      {"id":"a","name":"X","limits":"1"*4001},{"id":1,"name":"X"}):
            with self.assertRaises(BridgeError):
                analysis.project_info(value)
        source = Simulation({"species":["A"]}, self.db)
        copy = source.with_project("Test",conditions="cell")
        copy.config["species"].append("B")
        self.assertEqual(source.config,{"species":["A"]})
        self.assertEqual(copy.with_project("Test").config["project"],copy.config["project"])
        self.assertEqual(copy.with_project("Next").config["project"]["conditions"],"")
        with self.assertRaises(BridgeError):
            copy.with_project("Test",project_id="")

    def test_project_lookup_is_local_explicit_and_never_executes_code(self):
        import json
        root = self.path.parent
        payload=dict(format="easyreaktoro-simulation",schema_version=2,
                     config={"project":{"id":"1","name":"Lab"},"species":["A"]},
                     code_editor={"source":"raise Exception()"})
        (root/"model.ersim.json").write_text(json.dumps(payload))
        (root/"run").mkdir()
        (root/"run"/"simulation.ersim.json").write_text(json.dumps(payload))
        (root/"bad.ersim.json").write_text("{")
        (root/"linked.ersim.json").symlink_to(root/"model.ersim.json")
        found=Simulation.find_projects(root,name="Lab")
        self.assertEqual(len(found["settings"]),1)
        self.assertTrue(found["settings"][0]["has_code_editor"])
        self.assertEqual(len(found["unreadable"]),1)
        self.assertEqual(len(Simulation.find_projects(root,name="lab",recursive=True)["settings"]),2)
        self.assertEqual(Simulation.find_projects(root,name="Labs")["settings"],[])

    def test_comparison_never_picks_arbitrary_or_failed_point(self):
        def record(i):
            return {"species":[{"species":"Na+", "molality":.1*i}]}
        data = SimpleNamespace(summary=[dict({"pass":i+1},run_index=i+1,step=1,temperature_c=tc,
            pressure_bar=1,pH=6+i,diagram_status="failed" if i==2 else "success") for i,tc in enumerate([25,25,30,40])],record=record)
        cmp=analysis.result_comparison
        result=cmp(data,"pH",[[25,1,6],[30,1,5],[35,1,6],[40,1,8]])
        self.assertEqual([r.get("error") for r in result["comparisons"]],["ambiguous","failed","unmatched",None])
        self.assertEqual(result["statistics"]["matched"],1)
        values=cmp(data,"molality",[[1,1,0],[2,1,.1]],species="Na+",by="position")
        self.assertEqual(values["statistics"]["matched"],2)
        self.assertEqual(values["statistics"]["rmse"],0)
        self.assertEqual(cmp(data,"molality",[[1,1,0]],species="K+",by="position")["statistics"]["matched"],0)
        for pos in (0,1.1,-1,True):
            with self.assertRaises(BridgeError):
                cmp(data,"pH",[[pos,1,6]],by="position")
        with self.assertRaises(BridgeError):
            cmp(data,"pH",[[2,1,6]],species="Na+")
