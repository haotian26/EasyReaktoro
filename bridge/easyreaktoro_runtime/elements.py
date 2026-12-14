"""Element inventories from saved equilibrium points, independent of the live database.

All amounts here are mol of the selected element. H and O include the solvent.
Solution mass includes every aqueous species, including solvent and counterions.
"""
from __future__ import annotations

import math


_PHASES = ("aqueous", "mineral", "gas")
_FIELDS = ("dissolved_mol", "molal", "mmolal", "mg_kg_water", "ppm_solution",
           "solid_mol", "gas_mol", "total_mol", "solid_delta_mol",
           "water_mass_kg", "solution_mass_kg")


def _nonnegative(value):
    return type(value) in (int, float) and 0 <= value <= 1.7976931348623157e308


def _mass(value):
    value = float(value)
    return value if math.isfinite(value) and value > 0 else None


def build_element_basis(simulation):
    """Capture the actual solver matrix (without the charge row) and kg/mol masses."""
    elements = {str(e.symbol()): _mass(e.molarMass()) for e in simulation.system.elements()}
    phases = {name: phase for phase, names in simulation.groups.items() for name in names}
    species = {}
    for j, sp in enumerate(simulation.system.species()):
        name = str(sp.name())
        species[name] = {
            "phase": phases[name], "charge": float(sp.charge()), "molar_mass_kg_mol": _mass(sp.molarMass()),
            "composition": {symbol: float(simulation.formula[i, j])
                            for i, symbol in enumerate(elements) if simulation.formula[i, j] != 0},
        }
    return {"version": 1, "water_species": simulation.water or None,
            "atomic_mass_kg_mol": elements, "species": species}


def _basis(metadata):
    basis = metadata.get("element_basis") if isinstance(metadata, dict) else None
    if not isinstance(basis, dict) or type(basis.get("version")) is not int or basis["version"] != 1:
        return None
    masses, species = basis.get("atomic_mass_kg_mol"), basis.get("species")
    if not isinstance(masses, dict) or not masses or not isinstance(species, dict) or not species:
        return None
    # Some native databases include massless pseudo-components (e.g. electrons).
    # Keep the matrix intact but never present those as measurable elements.
    if any(not isinstance(e, str) or not e or
           (m is not None and not (_nonnegative(m) and m > 0)) for e, m in masses.items()):
        return None
    used = set()
    aqueous = False
    for name, sp in species.items():
        if not isinstance(name, str) or not name or not isinstance(sp, dict) or sp.get("phase") not in _PHASES:
            return None
        aqueous |= sp["phase"] == "aqueous"
        comp = sp.get("composition")
        if not isinstance(comp, dict) or not comp or any(
                e not in masses or not _nonnegative(c) or not c for e, c in comp.items()):
            return None
        used.update(comp)
    water = basis.get("water_species")
    if used != masses.keys():
        return None
    if aqueous:
        if (not isinstance(water, str) or water not in species or species[water]["phase"] != "aqueous"
                or species[water]["composition"] != {"H": 2, "O": 1}):
            return None
    elif water is not None:
        return None
    return basis


def element_list(metadata):
    """Only offer known elements. Legacy output cannot be inferred from display names."""
    basis = _basis(metadata)
    return sorted(e for e, m in basis["atomic_mass_kg_mol"].items() if m is not None) if basis else []


def _unavailable(reason):
    return {**dict.fromkeys(_FIELDS), "species": [], "phase_fractions": dict.fromkeys(_PHASES),
            "error": reason}


def element_point(record, metadata, element):
    """Report one equilibrium point. Mineral change is outlet minus its actual inlet."""
    summary = record.get("summary") if isinstance(record, dict) else None
    if not isinstance(summary, dict) or summary.get("diagram_status") == "failed" or summary.get("status") == "failed":
        return _unavailable("The equilibrium point is missing or failed.")
    basis = _basis(metadata)
    if basis is None:
        return _unavailable("No supported element basis is available. Run the simulation again.")
    if not isinstance(element, str) or not basis["atomic_mass_kg_mol"].get(element):
        return _unavailable("The selected element is unavailable in this result.")
    rows = record.get("species")
    if not isinstance(rows, list) or len(rows) != len(basis["species"]):
        return _unavailable("Incomplete species table at this point.")
    seen, carriers, solution_masses = set(), [], []
    water_mass = None
    for row in rows:
        name = row.get("species") if isinstance(row, dict) else None
        if not isinstance(name, str) or name in seen or name not in basis["species"]:
            return _unavailable("Duplicate or unrecognized species at this point.")
        seen.add(name)
        sp = basis["species"][name]
        phase, amount = sp["phase"], row.get("amount_mol")
        if (row.get("phase_type") != phase or not _nonnegative(amount)
                or row.get("run_index") != summary.get("run_index")):
            return _unavailable("Missing or inconsistent species data at this point.")
        if phase == "aqueous":
            mass = sp.get("molar_mass_kg_mol")
            kg = float(amount) * mass if _nonnegative(mass) and mass else None
            solution_masses.append(kg)
            if name == basis["water_species"] and kg and math.isfinite(kg):
                reported = summary.get("water_mass_kg", kg)
                if _nonnegative(reported) and math.isclose(kg, reported, rel_tol=1e-9):
                    water_mass = kg
        coefficient = sp["composition"].get(element)
        if coefficient is None:
            continue
        mol = float(amount) * coefficient
        inlet = row.get("inlet_amount_mol")
        inlet_mol = float(inlet) * coefficient if _nonnegative(inlet) else None
        if not _nonnegative(mol) or (inlet_mol is not None and not _nonnegative(inlet_mol)):
            return _unavailable("Element amount exceeds the numerical range.")
        carriers.append({"name": name, "phase": phase, "mol": mol, "inlet_mol": inlet_mol,
                         "delta_mol": mol - inlet_mol if inlet_mol is not None else None})
    try:
        return _report(carriers, water_mass, solution_masses, basis["atomic_mass_kg_mol"][element])
    except (OverflowError, ValueError):
        return _unavailable("Element totals exceed the numerical range.")


def _report(carriers, water_mass, solution_masses, atomic_mass):
    phase_mol = {p: math.fsum(row["mol"] for row in carriers if row["phase"] == p) for p in _PHASES}
    total, dissolved = math.fsum(phase_mol.values()), phase_mol["aqueous"]
    changes = [s["delta_mol"] for s in carriers if s["phase"] == "mineral"]
    result = {"total_mol": total, "dissolved_mol": dissolved, "solid_mol": phase_mol["mineral"],
              "gas_mol": phase_mol["gas"], "solid_delta_mol": math.fsum(changes) if None not in changes else None,
              "water_mass_kg": water_mass, "solution_mass_kg": None, "molal": None,
              "mmolal": None, "mg_kg_water": None, "ppm_solution": None}
    if water_mass:
        molal = dissolved / water_mass
        result.update(molal=molal, mmolal=molal * 1000, mg_kg_water=molal * atomic_mass * 1e6)
        if None not in solution_masses:
            solution_mass = math.fsum(solution_masses)
            result.update(solution_mass_kg=solution_mass, ppm_solution=dissolved * atomic_mass / solution_mass * 1e6)
    if any(v is not None and not math.isfinite(v) for v in result.values()):
        return _unavailable("Element concentrations exceed the numerical range.")
    for s in carriers:
        s["fraction"] = s["mol"] / total if total else None
        s["aqueous_fraction"] = s["mol"] / dissolved if s["phase"] == "aqueous" and dissolved else None
    result["phase_fractions"] = {p: n / total if total else None for p, n in phase_mol.items()}
    result["species"] = sorted(carriers, key=lambda s: (-s["mol"], s["name"]))
    return result


def write_element_csv(stream, records, metadata, element, job_id):
    """Stream all committed points, including failures and gaps, independently of the UI page."""
    import csv
    from .analysis import check
    check(isinstance(element, str) and element in element_list(metadata),
          "当前结果没有该元素的组成记录。")
    writer = csv.writer(stream)
    columns = ("run_index", "pass", "step", "temperature_c", "pressure_bar", "diagram_x", "diagram_y")
    revision = (metadata.get("database") or {}).get("records_sha256")
    writer.writerow(["job_id", "database_revision", "element", "run_index", "round_or_row",
                     "step_or_column", *columns[3:], *_FIELDS, "aqueous_fraction", "solid_fraction",
                     "gas_fraction", "error"])
    def safe(x):
        if isinstance(x, str) and x.lstrip().startswith(("=", "+", "-", "@")):
            return "'" + x
        return x
    count = 0
    for rec in records:
        report = element_point(rec, metadata, element)
        row = [job_id, revision, element, *(rec["summary"].get(k) for k in columns),
               *(report.get(k) for k in _FIELDS), *(report["phase_fractions"][k] for k in _PHASES),
               report.get("error")]
        writer.writerow(map(safe, row))
        count += 1
    check(count > 0)
    return count
