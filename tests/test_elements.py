"""Offline element inventories, unit conversions and native solver cross-checks."""
import copy
import json
import unittest

from bridge.easyreaktoro_runtime.elements import element_list, element_point
from bridge.easyreaktoro_runtime.service import Service
from bridge.easyreaktoro_runtime.simulation import Simulation
from bridge.easyreaktoro_runtime.simulation_jobs import database_source
from tests.test_simulation import config, reaktoro
from tests.test_simulation_diagram import diagram_config


def synthetic():
    # Round masses make an independent calculation possible without Reaktoro.
    species = [
        ("water", "aqueous", {"H": 2, "O": 1}, .018, 50, 50),
        ("ethanol", "aqueous", {"C": 2, "H": 6, "O": 1}, .046, 1, 0),
        ("salt", "aqueous", {"Na": 1, "Cl": 1}, .0585, 2, 2),
        ("dissolved gas", "aqueous", {"C": 1, "O": 2}, .044, 1, 1),
        ("rock", "mineral", {"C": 2, "Ca": 1, "Mg": 1, "O": 6}, .184, 1, 3),
        ("gas", "gas", {"C": 1, "O": 2}, .044, 3, 1),
    ]
    basis = dict(version=1, water_species="water", species={},
                 atomic_mass_kg_mol=dict(C=.012, H=.001, O=.016, Na=.023, Cl=.0355, Mg=.024, Ca=.04))
    record = dict(summary={"water_mass_kg": .9}, species=[])
    for name, phase, composition, mass, out, inlet in species:
        basis["species"][name] = dict(phase=phase, composition=composition, molar_mass_kg_mol=mass)
        record["species"].append(dict(species=name, phase_type=phase, amount_mol=out, inlet_amount_mol=inlet))
    return record, {"element_basis": basis}


class ElementTests(unittest.TestCase):
    def test_stoichiometry_and_different_denominators(self):
        record, meta = synthetic()
        before = copy.deepcopy((record, meta))
        self.assertEqual(element_list(meta), ["C", "Ca", "Cl", "H", "Mg", "Na", "O"])
        v = element_point(record, meta, "C")
        self.assertEqual(v["total_mol"], 8)
        self.assertEqual(v["dissolved_mol"], 3)
        self.assertEqual(v["solid_mol"], 2)
        self.assertEqual(v["solid_delta_mol"], -4)
        self.assertEqual(v["gas_mol"], 3)
        self.assertEqual(v["phase_fractions"], dict(aqueous=3/8, mineral=1/4, gas=3/8))
        self.assertAlmostEqual(v["molal"], 3/.9)
        self.assertAlmostEqual(v["mmolal"], 3000/.9)
        self.assertAlmostEqual(v["mg_kg_water"], 36000/.9)
        self.assertAlmostEqual(v["solution_mass_kg"], 1.107)
        self.assertAlmostEqual(v["ppm_solution"], 36000/1.107)
        carriers = {s["name"]: s for s in v["species"]}
        self.assertEqual(set(carriers), {"ethanol", "dissolved gas", "rock", "gas"})
        self.assertEqual(carriers["ethanol"]["fraction"], 2/8)
        self.assertEqual(carriers["ethanol"]["aqueous_fraction"], 2/3)
        self.assertIsNone(carriers["gas"]["aqueous_fraction"])
        self.assertEqual(carriers["rock"]["inlet_mol"], 6)
        self.assertEqual(element_point(record, meta, "H")["dissolved_mol"], 106)
        self.assertEqual(before, (record, meta))

    def test_unknown_basis_or_failed_node_does_not_imply_zero(self):
        record, meta = synthetic()
        future = copy.deepcopy(meta)
        future["element_basis"]["version"] = 2
        malformed = copy.deepcopy(meta)
        malformed["element_basis"]["species"]["ethanol"]["composition"]["C"] = True
        for invalid in (None, {}, future, malformed):
            self.assertEqual(element_list(invalid), [])
            result = element_point(record, invalid, "C")
            self.assertIn("error", result)
            self.assertIsNone(result["total_mol"])
        self.assertIn("error", element_point(record, meta, "Nb"))
        record["summary"]["diagram_status"] = "failed"
        failed = element_point(record, meta, "C")
        self.assertIsNone(failed["solid_delta_mol"])
        self.assertIsNone(failed["ppm_solution"])
        self.assertIsNone(failed["phase_fractions"]["aqueous"])
        self.assertFalse(failed["species"])
        json.dumps(failed, allow_nan=False)

    def test_invalid_or_missing_rows_are_not_summed_as_partial_totals(self):
        for change in (dict(species="gas"), dict(phase_type="mineral"), dict(amount_mol=True),
                       dict(amount_mol=-1), dict(amount_mol=float("nan")), dict(amount_mol=None),
                       dict(amount_mol=10**500), dict(run_index=4)):
            record, meta = synthetic()
            record["species"][0].update(change)
            self.assertIsNone(element_point(record, meta, "C")["total_mol"], change)
        record, meta = synthetic()
        record["species"].pop()
        self.assertIsNone(element_point(record, meta, "C")["total_mol"])

    def test_missing_inlet_or_molar_mass_does_not_invent_a_change_or_ppm(self):
        record, meta = synthetic()
        record["species"][4].pop("inlet_amount_mol")
        meta["element_basis"]["species"]["salt"].pop("molar_mass_kg_mol")
        v = element_point(record, meta, "C")
        self.assertIsNone(v["solid_delta_mol"])
        self.assertIsNone(v["ppm_solution"])
        self.assertEqual(v["solid_mol"], 2)
        self.assertAlmostEqual(v["mg_kg_water"], 40000)
        record["summary"]["water_mass_kg"] = 0
        self.assertIsNone(element_point(record, meta, "C")["molal"])

    def test_zero_inventory_differs_from_undefined_fractions(self):
        record, meta = synthetic()
        for row in record["species"][1:]:
            row["amount_mol"] = 0
        v = element_point(record, meta, "C")
        self.assertEqual(v["total_mol"], 0)
        self.assertEqual(v["ppm_solution"], 0)
        self.assertTrue(all(f is None for f in v["phase_fractions"].values()))
        self.assertTrue(all(s["fraction"] is None and s["aqueous_fraction"] is None for s in v["species"]))


@unittest.skipIf(reaktoro is None, "External Reaktoro required")
class NativeElementTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.service = Service()
        cls.handle = cls.service.handle(cls.service.open_official("SUPCRT", "supcrtbl")["handle_id"])

    @classmethod
    def tearDownClass(cls):
        cls.service.simulation_jobs.close()

    def solve(self, cfg):
        sim = Simulation(dict(config=cfg, records=self.handle["records"], source=database_source(self.handle)))
        rows = []
        meta = sim.run(rows.append)
        self.assertEqual(meta["element_basis"]["version"], 1)
        # Exercise saved JSON only, ignoring any live database after the run.
        return json.loads(json.dumps([rows, meta], allow_nan=False))

    def test_native_mass_units_and_solvent(self):
        rows, meta = self.solve(config())
        self.assertEqual(meta["element_basis"]["species"]["H+"]["charge"], 1)
        v = element_point(rows[0], meta, "Na")
        self.assertAlmostEqual(v["dissolved_mol"], .1, places=11)
        self.assertAlmostEqual(v["solution_mass_kg"], 1 + .1 * .058442468, places=10)
        self.assertAlmostEqual(v["ppm_solution"], .1 * .022989768 * 1e6 / (1 + .1 * .058442468), places=6)
        self.assertAlmostEqual(v["water_mass_kg"], rows[0]["summary"]["water_mass_kg"])

    def test_per_point_change_uses_transferred_mineral_inlet(self):
        cfg = config(mode="repeated_flushing", passes=2, solid_distribution="per_point",
                     points=[dict(temperature_c=100, pressure_bar=p) for p in (300, 200)])
        cfg["species"] += ["Ca+2", "HCO3-", "CO3-2", "CO2(aq)", "Calcite"]
        cfg["inputs"].append(dict(species="Calcite", amount=.1, unit="mol"))
        rows, meta = self.solve(cfg)
        self.assertEqual(len(rows), 4)
        for i, row in enumerate(rows):
            v = element_point(row, meta, "Ca")
            inlet = .1 if i < 2 else element_point(rows[i - 2], meta, "Ca")["solid_mol"]
            self.assertAlmostEqual(v["solid_delta_mol"], v["solid_mol"] - inlet, places=13)
            balance = next(b for b in row["balances"] if b["component"] == "Ca")
            self.assertAlmostEqual(v["total_mol"], balance["output_mol"], places=13)

    def test_dry_system_has_no_solvent_concentration(self):
        cfg = config(species=["CO2(g)", "N2(g)"], gas_model="ideal",
                     inputs=[dict(species="CO2(g)", amount=.4, unit="mol"),
                             dict(species="N2(g)", amount=.6, unit="mol")])
        rows, meta = self.solve(cfg)
        v = element_point(rows[0], meta, "N")
        self.assertAlmostEqual(v["gas_mol"], 1.2, places=12)
        self.assertEqual(v["phase_fractions"]["gas"], 1)
        self.assertIsNone(v["molal"])
        self.assertIsNone(v["ppm_solution"])

    def test_diagram_uses_saved_equilibrium_including_exchange(self):
        rows, meta = self.solve(diagram_config())
        self.assertEqual(len(rows), 6)
        for row in rows:
            for element in element_list(meta):
                v = element_point(row, meta, element)
                expected = next(b for b in row["balances"] if b["component"] == element)
                self.assertAlmostEqual(v["total_mol"], expected["output_mol"], places=11)
                if element == "C":
                    dominant = max(s["aqueous_fraction"] for s in v["species"])
                    self.assertAlmostEqual(dominant, row["summary"]["diagram_share"], places=10)
