"""Compare committed saved records, without opening the user's databases."""
import json
from pathlib import Path
import tempfile
import unittest

from bridge.easyreaktoro_runtime.api import Database, Simulation
from bridge.easyreaktoro_runtime.errors import BridgeError
from bridge.easyreaktoro_runtime.run_comparison import compare_runs, overlay_runs
from bridge.easyreaktoro_runtime.simulation_jobs import Jobs
from tests.test_saved_results_readonly import contents, make_result, read_only
from tests.test_simulation import config, reaktoro


class RunComparison(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.paths = []
        for i in range(3):
            parent = Path(tmp.name)/str(i)
            parent.mkdir()
            root = make_result(parent)
            manifest = root/"run.json"
            manifest.write_text(json.dumps(dict(json.loads(manifest.read_text()), job_id="abc"[i]*32)))
            f = root/"metadata.json"
            data = json.loads(f.read_text())
            data["config"].update(materials=[dict(id="m", inputs=[dict(species="H2O", amount=1+i, unit="kg")])])
            data["database"] = dict(name="Test", records_sha256=str(i), calculations={"H2O": str(i)})
            f.write_text(json.dumps(data))
            points = root/"points.ndjson"
            rows = [json.loads(l) for l in points.read_text().splitlines()]
            for j,row in enumerate(rows):
                row["summary"].update(temperature_c=25,pH=8+j+i*2)
            points.write_text("".join(json.dumps(row)+"\n" for row in rows))
            self.paths.append(root)
        self.parameter = "/materials/0/inputs/0/amount"

    def test_overlay_keeps_independent_sampling_order_and_only_returns_chart_data(self):
        target = self.paths[1]
        f = target/"points.ndjson"
        row = json.loads(f.read_text().splitlines()[0])
        rows = []
        for i, (temp, pressure) in enumerate([(250, 700), (150, 710), (150, 715), (200, 720)]):
            row["summary"].update(run_index=i, step=i+1, temperature_c=temp, pressure_bar=pressure, pH=i+2)
            rows.append(json.dumps(row))
        f.write_text("\n".join(rows)+"\n")
        f = target/"status.json"
        f.write_text(json.dumps(dict(json.loads(f.read_text()), completed=4, total=4)))
        f = target/"metadata.json"
        f.write_text(json.dumps(dict(json.loads(f.read_text()), loop_axes={"inner":{"target":"pressure_bar"}})))
        before = [contents(p) for p in self.paths]
        with read_only(target):
            data = Jobs().dispatch(None, dict(action="overlay_runs", paths=list(map(str, self.paths)), metric="pH"))
        self.assertEqual([contents(p) for p in self.paths], before)
        a, b = data["runs"]
        self.assertEqual(data["unit"], "1")
        self.assertEqual(set(a), {"id", "name", "points", "warnings"})
        self.assertEqual([a["id"], b["id"]], ["b"*32, "c"*32])
        self.assertEqual(a["warnings"], ["database"])
        self.assertEqual([(p["step"], p["temperature_c"], p["pressure_bar"], p["value"]) for p in a["points"]],
                         [(1,250,700,2), (2,150,710,3), (3,150,715,4), (4,200,720,5)])
        self.assertEqual([p["value"] for p in b["points"]], [12,13])
        encoded = json.dumps(data, allow_nan=False)
        for private in [str(target), "/Users/", "changes", "sensitivity", "delta", "simulation.ersim.json"]:
            self.assertNotIn(private, encoded)
        with self.assertRaises(BridgeError):
            compare_runs(self.paths)  # Different path axes remain ineligible for subtraction.

    def test_overlay_rejects_copies_without_discarding_an_existing_curve(self):
        original = self.paths[1]/"run.json"
        for index in [0, 2]:
            (self.paths[index]/"run.json").write_bytes(original.read_bytes())
            with self.assertRaisesRegex(BridgeError, "同一次模拟"):
                overlay_runs(self.paths, metric="pH")
            (self.paths[index]/"run.json").write_text(json.dumps(dict(json.loads(original.read_text()), job_id="abc"[index]*32)))

    def test_overlay_breaks_curves_at_failures_gaps_and_missing_values(self):
        f = self.paths[1]/"points.ndjson"
        row = json.loads(f.read_text().splitlines()[0])
        samples = []
        for i, step in enumerate([1,3,4,5,6,6,7]):
            row["summary"].update(run_index=i, step=step, temperature_c=50+i, pH=None if step==4 else step,
                                  status="failed" if step==3 else "completed")
            row["constraints"] = [{"kind":"ph"}] if step==5 else []
            samples.append(json.dumps(row))
        f.write_text("\n".join(samples)+"\n")
        result = overlay_runs(self.paths[:2], metric="pH")["runs"][0]
        pts = result["points"]
        self.assertEqual([p.get("error") for p in pts],
                         [None,"unmatched","failed","missing",None,"ambiguous","ambiguous",None])
        self.assertEqual([p["value"] for p in pts], [1,None,None,None,5,None,None,7])
        self.assertEqual(pts[4]["controlled"],"ph")
        self.assertIn("partial", result["warnings"])
        self.assertIn("controlled", result["warnings"])

    def test_overlay_maximum_selection_full_paths_and_missing_files(self):
        for i in range(3, 6):
            parent = self.paths[0].parent.parent / str(i)
            parent.mkdir()
            self.paths.append(make_result(parent, total=205, count=205))
            manifest = self.paths[-1]/"run.json"
            manifest.write_text(json.dumps(dict(json.loads(manifest.read_text()), job_id=str(i)*32)))
        data = overlay_runs(self.paths, metric="delta_amount_mol", species="H2O")
        self.assertEqual([len(r["points"]) for r in data["runs"]], [2, 2, 205, 205, 205])
        end = data["runs"][-1]["points"][-1]
        self.assertEqual((end["step"], end["temperature_c"], end["value"]), (205, 229, 0))
        with self.assertRaisesRegex(BridgeError, "完整、可读") as error:
            overlay_runs([self.paths[0], self.paths[1]/"absent"], metric="pH")
        self.assertNotIn(str(self.paths[1]), str(error.exception))

    def test_overlay_rounds_and_metric_validation(self):
        for paths, kw in [(self.paths,{}),(self.paths,{"metric":"unknown"}),(self.paths,{"metric":"pH","cycle":0}),
                          (self.paths,{"metric":"molality","species":"H2O"}),
                          (self.paths,{"metric":"total_mol","element":"Na"}),
                          (self.paths,{"metric":"amount_mol","species":"Na+"}),
                          (self.paths[:1],{"metric":"pH"}),(self.paths*3,{"metric":"pH"}),
                          (self.paths*2,{"metric":"pH"})]:
            with self.subTest(kw=kw), self.assertRaises(BridgeError):
                overlay_runs(paths, **kw)
        for target in self.paths[:2]:
            f = target/"points.ndjson"
            rows = [json.loads(s) for s in f.read_text().splitlines()]
            rows[1]["summary"].update({"pass":2, "step":1})
            f.write_text("".join(json.dumps(row)+"\n" for row in rows))
        with self.assertRaisesRegex(BridgeError, "轮次"):
            overlay_runs(self.paths, metric="amount_mol", species="H2O", cycle=2)
        result = overlay_runs(self.paths[:2], metric="amount_mol", species="H2O", cycle=2)
        self.assertEqual(result["cycle"], 2)
        self.assertEqual([p["value"] for p in result["runs"][0]["points"]], [11])
        f = self.paths[1]/"metadata.json"
        f.write_text(json.dumps(dict(json.loads(f.read_text()), diagram={"x":{}, "y":{}})))
        with self.assertRaisesRegex(BridgeError, "反应路径"):
            overlay_runs(self.paths, metric="pH")

    def test_overlay_pairs_x_and_y_from_the_same_point(self):
        f = self.paths[1]/"points.ndjson"
        samples = []
        for i, (value, ph) in enumerate([(12,6), (10,6), (None,7), (5,None), (0,9)]):
            row = json.loads(f.read_text().splitlines()[0])
            row["summary"].update(step=i+1, run_index=i, pH=ph)
            row["species"][0].update(amount_mol=value, run_index=i)
            samples.append(json.dumps(row))
        f.write_text("\n".join(samples)+"\n")
        x = dict(metric="amount_mol", species="H2O")
        data = Jobs().dispatch(None, dict(action="overlay_runs", paths=list(map(str, self.paths)),
                                         metric="pH", x_quantity=x))
        self.assertEqual(data["x_unit"], "mol")
        self.assertEqual(data["unit"], "1")
        a, b = data["runs"]
        self.assertIn("partial", a["warnings"])
        self.assertEqual([(p["x_value"],p["value"]) for p in a["points"]],
                         [(12,6), (10,6), (None,7), (5,None), (0,9)])
        self.assertEqual(a["points"][2]["x_error"], "missing")
        self.assertEqual(a["points"][3]["error"], "missing")
        self.assertEqual([(p["x_value"],p["value"]) for p in b["points"]], [(10,12),(11,13)])
        reverse = overlay_runs(self.paths, **x, x_quantity=dict(metric="pH"))
        self.assertEqual([(p["x_value"],p["value"]) for p in reverse["runs"][0]["points"]],
                         [(6,12), (6,10), (7,None), (None,5), (9,0)])
        ordinary = overlay_runs(self.paths, metric="pH")
        self.assertNotIn("x_unit", ordinary)
        self.assertNotIn("x_value", ordinary["runs"][0]["points"][0])

    def test_overlay_requires_at_least_one_complete_pair_in_each_run(self):
        f = self.paths[1]/"points.ndjson"
        rows = [json.loads(s) for s in f.read_text().splitlines()]
        rows[0]["species"][0]["amount_mol"] = None
        rows[1]["summary"]["pH"] = None
        f.write_text("".join(json.dumps(row)+"\n" for row in rows))
        for x in [dict(metric="amount_mol", species="H2O"), dict(metric="molal",element="Na"),
                  dict(metric="Eh_V")]:
            with self.subTest(x=x), self.assertRaisesRegex(BridgeError, "横纵轴"):
                overlay_runs(self.paths, metric="pH", x_quantity=x)
        for x in [0, [], {}, dict(metric="not_supported"), dict(metric="molality"),
                  dict(metric="pH",species="H2O"), dict(metric="amount_mol",element="H"),
                  dict(metric="molal",element="H",species="H2O"), dict(metric="Eh_V",unit="mV")]:
            with self.subTest(x=x), self.assertRaisesRegex(BridgeError, "请选择可叠加"):
                overlay_runs(self.paths, metric="pH", x_quantity=x)

    def test_overlay_rejects_phase_and_unit_conflicts_on_either_axis(self):
        f = self.paths[1]/"points.ndjson"
        rows = [json.loads(s) for s in f.read_text().splitlines()]
        qty = dict(metric="amount_mol", species="H2O")
        rows[0]["species"].append(dict(rows[0]["species"][0]))
        f.write_text("".join(json.dumps(row)+"\n" for row in rows))
        data = overlay_runs(self.paths, metric="pH", x_quantity=qty)
        self.assertEqual(data["runs"][0]["points"][0]["x_error"], "ambiguous")
        self.assertIsNone(data["runs"][0]["points"][0]["x_value"])
        rows[0]["species"].pop()
        for phase, unit in [("mineral","mol"),("aqueous","g")]:
            for row in rows:
                row["species"][0]["phase_type"] = phase
            f.write_text("".join(json.dumps(row)+"\n" for row in rows))
            meta = self.paths[1]/"metadata.json"
            doc = json.loads(meta.read_text())
            doc["field_info"] = {"amount_mol":["Quantity","Quantity",unit]}
            meta.write_text(json.dumps(doc))
            for opts in [dict(metric="pH", x_quantity=qty), qty]:
                with self.subTest(opts=opts,phase=phase), self.assertRaisesRegex(BridgeError, "相态或指标单位"):
                    overlay_runs(self.paths, **opts)

    def test_inputs_repeated_conditions_hash_differences_and_read_only(self):
        before = [contents(p) for p in self.paths]
        data = compare_runs(self.paths, parameter=self.parameter)
        self.assertEqual([contents(p) for p in self.paths], before)
        self.assertEqual(data["changes"][0]["key"], self.parameter)
        for i, run in enumerate(data["runs"]):
            self.assertEqual([p["value"] for p in run["points"]], [8+2*i,9+2*i])
            self.assertEqual([p["delta"] for p in run["points"]], [2*i,2*i])
            self.assertIsNone(run["points"][1]["sensitivity"])
            if i:
                self.assertIn("database",run["warnings"])
                self.assertEqual(run["changed_species"],["H2O"])
        json.dumps(data, allow_nan=False)
        self.assertEqual(compare_runs(self.paths,metric="amount_mol",species="H2O")["runs"][0]["points"][0]["value"],10)
        self.assertIsNone(compare_runs(self.paths,metric="molality",species="H2O")["runs"][0]["points"][1]["value"])
        self.assertIsNone(compare_runs(self.paths,metric="total_mol",element="H")["runs"][1]["points"][1]["value"])

    def test_different_conditions_and_other_changes_never_produce_a_slope(self):
        f = self.paths[1]/"metadata.json"
        doc = json.loads(f.read_text())
        doc["database"] = json.loads((self.paths[0]/"metadata.json").read_text())["database"]
        f.write_text(json.dumps(doc))
        def samples():
            return compare_runs(self.paths[:2], parameter=self.parameter)["runs"][1]["points"]
        self.assertEqual(samples()[1]["sensitivity"], 2)
        points = self.paths[1]/"points.ndjson"
        rows = [json.loads(s) for s in points.read_text().splitlines()]
        rows[0]["summary"]["temperature_c"] = 50
        points.write_text("".join(json.dumps(row)+"\n" for row in rows))
        a, b = samples()
        self.assertTrue(a["different_tp"])
        self.assertEqual(a["delta"], 2)
        self.assertIsNone(a["sensitivity"])
        self.assertEqual(b["sensitivity"], 2)
        doc["config"]["bootstrap"] = not doc["config"].get("bootstrap", False)
        f.write_text(json.dumps(doc))
        self.assertIsNone(samples()[1]["sensitivity"])

    def test_different_input_units_or_zero_dx_never_give_a_slope(self):
        for unit in ("g","kg"):
            f = self.paths[-1]/"metadata.json"
            data = json.loads(f.read_text())
            data["config"]["materials"][0]["inputs"][0].update(amount=1 if unit=="kg" else 3,unit=unit)
            f.write_text(json.dumps(data))
            run = compare_runs(self.paths, parameter=self.parameter)["runs"][-1]
            self.assertIsNone(run["points"][0]["sensitivity"])
            self.assertIn("no_delta",run["warnings"])
            with self.assertRaises(BridgeError):
                compare_runs(self.paths[::2], parameter=self.parameter)

    def test_ambiguous_failed_and_missing(self):
        f = self.paths[1]/"points.ndjson"
        lines = f.read_text().splitlines()
        row = json.loads(lines[1])
        row["summary"]["diagram_status"] = "failed"
        f.write_text(lines[0]+"\n"+lines[0]+"\n"+json.dumps(row)+"\n")
        f = self.paths[2]/"points.ndjson"
        f.write_text(lines[0]+"\n")
        _,dup,short = compare_runs(self.paths)["runs"]
        self.assertEqual([p["error"] for p in dup["points"]],["ambiguous","failed"])
        self.assertTrue(all(p["delta"] is None for p in dup["points"]))
        self.assertEqual(short["points"][1]["error"],"unmatched")
        self.assertTrue(short["partial"])

    def test_controlled_output_never_has_a_slope(self):
        f = self.paths[0]/"points.ndjson"
        rows = [json.loads(line) for line in f.read_text().splitlines()]
        rows[0]["constraints"] = [{"kind":"ph"}]
        f.write_text("".join(json.dumps(row)+"\n" for row in rows))
        result = compare_runs(self.paths,parameter=self.parameter)
        first,second = result["runs"][1]["points"]
        self.assertIsNone(first["sensitivity"])
        self.assertTrue(first["constrained_pair"])
        self.assertIsNone(second["sensitivity"])
        self.assertFalse(second.get("constrained_pair", False))
        for run in compare_runs(self.paths,metric="pressure_bar",parameter=self.parameter)["runs"]:
            self.assertIn("controlled", run["warnings"])
            self.assertTrue(all(p["sensitivity"] is None for p in run["points"]))

    def test_invalid_selection_and_mixed_grid(self):
        for paths,kw in [([self.paths[0]]*2,{}),(self.paths,{"cycle":True}),
                         (self.paths,{"species":"H2O"}),(self.paths,{"parameter":"/name"}),
                         (self.paths,{"metric":"amount_mol"}),(self.paths,{"metric":"total_mol"})]:
            with self.subTest(kw=kw), self.assertRaises(BridgeError):
                compare_runs(paths,**kw)
        f = self.paths[1]/"metadata.json"
        data = json.loads(f.read_text())
        data.update(diagram={"x":{"variable":"temperature"},"y":{"variable":"ph"}})
        data["config"]["calculation_type"] = "predominance"
        f.write_text(json.dumps(data))
        with self.assertRaises(BridgeError):
            compare_runs(self.paths)

    @unittest.skipUnless(reaktoro, "Reaktoro required")
    def test_official_result_files(self):
        db = Database.official("SUPCRT","supcrtbl")
        with tempfile.TemporaryDirectory() as work:
            paths = []
            for n in (0.1,0.2):
                cfg = config()
                cfg["inputs"][1]["amount"] = n
                paths.append(Simulation(cfg,db).run(work,name="Brine "+str(n),timeout=60).path)
            data = compare_runs(paths,metric="total_mol",element="Na",parameter="/materials/0/inputs/1/amount")
            independent = overlay_runs(paths, metric="total_mol", element="Na")
            self.assertAlmostEqual(independent["runs"][0]["points"][0]["value"], 0.2, places=7)
            self.assertIn("controlled", independent["runs"][0]["warnings"])
            paired = overlay_runs(paths, metric="amount_mol", species="Na+",
                                  x_quantity=dict(metric="total_mol", element="Na"))
            self.assertAlmostEqual(paired["runs"][0]["points"][0]["x_value"], 0.2, places=7)
            self.assertEqual(paired["x_unit"], "mol")
            point = data["runs"][1]["points"][0]
            self.assertAlmostEqual(point["value"],0.2,places=7)
            self.assertAlmostEqual(point["delta"],0.1,places=7)
            self.assertEqual(point["controlled"], "balance")
            self.assertIsNone(point["sensitivity"])
            from bridge.easyreaktoro_runtime.api import Results
            ions = Results(paths[0]).compare_runs(paths[1],metric="amount_mol",species="Na+",
                                                   parameter="/materials/0/inputs/1/amount")
            ion = ions["runs"][1]["points"][0]
            self.assertAlmostEqual(ion["sensitivity"], ion["delta"] / .1)
            self.assertGreater(ion["sensitivity"], 0)
