"""Ten SUPCRT points through the shared API and its isolated solver.

Numerical anchors use Reaktoro 2.13.0, supcrtbl, and the restricted species
sets below. They detect model or database drift, not experimental agreement.
Review intentional changes to these inputs before updating any reference.
"""
import json
import tempfile
import unittest

from bridge.easyreaktoro_runtime.api import Database, Simulation
from bridge.easyreaktoro_runtime.service import reaktoro
from tests.test_simulation import config
from tests.test_simulation_diagram import diagram_config


@unittest.skipIf(reaktoro is None, "External Reaktoro required")
class ScientificRegressionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.db = Database.official("SUPCRT", "supcrtbl")

    def solve(self, cfg, expected):
        sim = Simulation(cfg, self.db)
        preview = list(sim.preview())
        self.assertEqual(len(preview), expected)
        with tempfile.TemporaryDirectory() as tmp:
            result = sim.run(tmp)
            self.assertTrue(result.complete)
            rows = list(result)
        self.assertEqual(len(rows), expected)
        for plan, row in zip(preview, rows):
            s = row["summary"]
            for key in ("temperature_c", "pressure_bar"):
                self.assertAlmostEqual(s[key], plan[key], delta=1e-8)
            balances = {b["component"]: b for b in row["balances"]}
            self.assertAlmostEqual(balances["charge"]["output_mol"], 0, delta=1e-10)
            for name, b in balances.items():
                self.assertAlmostEqual(b["input_mol"] + b.get("external_exchange_mol", 0),
                                       b["output_mol"], delta=1e-10, msg=name)
        return rows

    def test_brine_calcite_flushing(self):
        # Fresh 1 kg water + 0.1 mol NaCl each round. Each cell starts with
        # 0.4 mmol calcite. The cold cell runs out during the second round.
        cfg = config(mode="repeated_flushing", passes=2, solid_distribution="per_point",
                     activity_model="davies", points=[
                         dict(label=str(t), temperature_c=t, pressure_bar=200) for t in (25, 150)])
        cfg["species"] += ["Ca+2", "HCO3-", "CO3-2", "CO2(aq)", "Calcite"]
        cfg["inputs"].append(dict(species="Calcite", amount=0.0004, unit="mol"))
        rows = self.solve(cfg, 4)
        species = [{r["species"]: r for r in row["species"]} for row in rows]
        # Reference Ca in solution (mmol), Na activity coefficient and water activity.
        calcium = (0.25515803, 0.21072859, 0.14484197, 0.21072859)
        gamma_na = (0.78019349, 0.86355898, 0.78041737, 0.86355898)
        water = (0.99664047, 0.99659569, 0.99664413, 0.99659569)
        for i, row in enumerate(rows):
            cycle, step = divmod(i, 2)
            s, sp = row["summary"], species[i]
            with self.subTest(round=cycle + 1, step=step + 1):
                self.assertEqual((s["pass"], s["step"], s["temperature_c"], s["pressure_bar"]),
                                 (cycle + 1, step + 1, (25, 150)[step], 200))
                self.assertAlmostEqual(sp["Ca+2"]["amount_mol"] * 1000, calcium[i], delta=1e-6)
                self.assertAlmostEqual(sp["Na+"]["activity_coefficient"], gamma_na[i], delta=2e-6)
                self.assertAlmostEqual(s["water_activity"], water[i], delta=2e-7)
                self.assertAlmostEqual(sp["Na+"]["amount_mol"] + sp["NaCl(aq)"]["amount_mol"],
                                       0.1, delta=1e-10)
                for name, r in sp.items():
                    if name == "Calcite":
                        inlet = species[i - 2][name]["amount_mol"] if cycle else 0.0004
                    elif step:
                        inlet = species[i - 1][name]["amount_mol"]
                    elif name == "H2O(aq)":
                        inlet = species[0][name]["inlet_amount_mol"]
                    else:
                        inlet = 0.1 if name == "NaCl(aq)" else 0.0
                    self.assertAlmostEqual(r["inlet_amount_mol"], inlet, delta=1e-12, msg=name)
                self.assertLess(max(abs(b["error_mol"]) for b in row["process_balance"]), 1e-9)
        self.assertLess(species[2]["Calcite"]["amount_mol"], 1e-12)
        self.assertGreater(species[1]["Calcite"]["amount_mol"], 0.0004)
        self.assertLess(species[3]["Calcite"]["amount_mol"], species[1]["Calcite"]["amount_mol"])

    def test_open_carbonate_grid(self):
        # Independent ideal solutions, 1 mmol C each. H+ sets pH, Cl- balances charge.
        rows = self.solve(diagram_config(), 6)
        shares = (0.99551495, 0.97381800, 0.97912346, 0.99466118, 0.97521924, 0.98546529)
        for i, row in enumerate(rows):
            y, x = divmod(i, 3)
            s = row["summary"]
            with self.subTest(row=y + 1, column=x + 1):
                self.assertEqual(s["diagram_status"], "ok")
                self.assertEqual((s["temperature_c"], s["pressure_bar"]), ((25, 50)[y], 1))
                self.assertAlmostEqual(s["pH"], (4, 8, 12)[x], delta=1e-7)
                dominant = ("CO2(aq)", "HCO3-", "CO3-2")[x]
                self.assertEqual(json.loads(s["diagram_category"]), [dominant])
                self.assertAlmostEqual(s["diagram_share"], shares[i], delta=2e-6)
                n = {r["species"]: r["amount_mol"] for r in row["species"]}
                self.assertAlmostEqual(n[dominant] / 0.001, s["diagram_share"], delta=1e-8)
                dose = {r["exchange_formula"]: r["exchange_mol"] for r in row["constraints"]}
                self.assertAlmostEqual(dose["H+"], dose["Cl-"], delta=1e-10)
                self.assertAlmostEqual(n["Cl-"] + n["NaCl(aq)"], 0.1 + dose["Cl-"], delta=1e-10)
                self.assertGreater(dose["H+"] if x == 0 else -dose["H+"], 0)
