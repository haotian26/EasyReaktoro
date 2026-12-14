# EasyReaktoro for Python and Jupyter

Download the application or the Python wheel you need from [EasyReaktoro v0.25.1](https://github.com/haotian26/EasyReaktoro/releases/tag/v0.25.1). The desktop app, simulation API and RTDB reader can each be used independently. Choose an existing environment with Reaktoro and NumPy. The reference environment is Python 3.12 and Reaktoro 2.13.0 on an Apple Silicon Mac. A database can pin a specific Reaktoro version. PyYAML is useful for native YAML comparisons. The wheels contain no databases, personal settings, Python interpreter or Reaktoro installation.

## Choose an interface

| Task | Install | Import |
| --- | --- | --- |
| Work directly with a Reaktoro Database | easyreaktoro-rtdb | `from rtdb import load_database` |
| Run a desktop-compatible simulation or use the CLI | easyreaktoro | `from easyreaktoro import Database, Simulation, Results` |
| Use the desktop app | EasyReaktoro.app | Select a Reaktoro environment in Settings |

From the directory containing the wheels, install just the package you need. Use the same Python interpreter as the notebook kernel. Restart the kernel after installing.

```bash
# For simulations and the command line
python -m pip install --no-index --no-deps easyreaktoro-0.7.3-py3-none-any.whl
```

```bash
# For standalone RTDB reading
python -m pip install --no-index --no-deps easyreaktoro_rtdb-0.7.3-py3-none-any.whl
```

For a read-only installation, add `--target "$HOME/easyreaktoro-packages"` to the chosen command and set `PYTHONPATH` to that directory for the process. The simulation API includes its own copy of the reader. For a direct reader example see [RTDB in Python](RTDB_PYTHON.md).

## Run an example without a personal database

Start in a new working directory. The six species and ideal activity model make this a small reproducibility check. Select an appropriate system and activity model for a research calculation.

```python
from easyreaktoro import Database, Simulation, Results

db = Database.official("SUPCRT", "supcrtbl")
sim = Simulation.path(
    database=db, name="Brine",
    species=["H2O(aq)", "H+", "OH-", "Na+", "Cl-", "NaCl(aq)"],
    inputs=[("H2O(aq)", 1, "kg"), ("NaCl(aq)", 0.1, "mol")],
    points=[(25, 1), (50, 5)],
    activity_model="ideal", transfer="closed",
)
plan = sim.validate()
print(plan["total"], plan["dependencies"], plan["ion_size_audit"])
for point in sim.preview():
    print(point)
settings = sim.save("Brine.ersim.json")
result = Simulation.load(settings, db).run(".")
assert result.complete
for point in Results(result.path):
    print(point["summary"]["pH"], point["summary"]["max_component_balance_error_mol"])
```

Temperatures use °C, pressures use bar and amounts use mol, g or kg. Path and round numbers in the preview start at 1. Each point in an `independent` scan gets the starting composition again. A `closed` path carries the preceding equilibrium inventory. A fraction map such as `{"aqueous": 1, "mineral": 0.2}` feeds the original composition at the first point, then carries all aqueous species and 20% of the preceding minerals. Omitted phases stay behind.

For a multi-round schedule, fixed pH, gas fugacity or a predominance grid, save a setting in the desktop app and use `Simulation.load(path, db)`. You can also pass the desktop configuration dictionary to `Simulation(config, db)`. Preview reports effective conditions, formula assignments and active sources. Actual transferred amounts depend on equilibrium and appear in the result. Diagram nodes are independent.

The simulation name creates a new subdirectory in the existing output directory. Existing files and results are preserved. Open the .ersim.json in Simulation or the saved result folder in Results. `Results.complete` checks completion and failed points. Inspect a partial run with `Results(folder)` if a run fails. See [simulation details](SIMULATION.md).

## Use an RTDB

```python
from easyreaktoro import Database

db = Database("study.rtdb")
print(db.source["file_sha256"])
print(db.check())
print([s["name"] for s in db.search("NaCl")])
```

Use the exact record name with `db.inspect(name)` to see its record, required species and dependent records. `db.evaluate(name, 25, 1)` checks one property state. A dependency can supply a standard-state model without being a participant in equilibrium.

An explicit database takes precedence. `Database.default()` checks `EASYREAKTORO_DATABASE` first and then the macOS desktop default. It raises an error if neither identifies a database. Imported settings cannot select a local file on their own. On a changed database identity, changed calculations or unverifiable legacy input, review the changes before calling `Simulation.load(path, db, rebind=True)`. Code written by a user requires separate desktop review. The CLI does not execute a custom solver from a settings file.

## Compare records

Use two or more distinct, exact names. This example runs with an official database.

```python
from easyreaktoro import Database

db = Database.official("SUPCRT", "supcrtbl")
columns = db.compare(["Na+", "Cl-"], temperature_c=25, pressure_bar=1)
for col in columns:
    print(col["record"]["name"], col.get("error") or col["evaluation"]["properties"])
```

The order matches the supplied names. Omit both conditions for records alone. Missing or ambiguous names and incomplete conditions raise an error. At a valid temperature and pressure, a failed trial returns an `error` for that record. Unavailable properties have value `None`. Compare units, standard states, citation and the range of each parameterization before choosing a model. A successful trial only establishes that the model returned a value under those conditions.

## Curves, measurements and study settings

Continue the brine example in the same working directory. The values below are synthetic checks for the interface.

```python
curve = db.curve(
    ["Na+", "Cl-"], property="G0", axis="temperature_c",
    start=25, stop=50, fixed=5, count=31,
    target="Na+", observations=[(30.5, -261900)],
)
print(curve["unit"], curve["comparisons"])

study = sim.with_project("Brine series", conditions="0.1 mol salt per kg water",
                         assumptions="Closed path", limits="Ideal solution")
study.save("Brine study.ersim.json")
candidates = Simulation.find_projects(".", name="Brine series")
print(candidates["settings"], candidates["unreadable"])
restored = Simulation.load("Brine study.ersim.json", db)
print(restored.config["project"])
print(result.information())
pairs = result.compare_observations("pH", [(25, 1, 7.0), (50, 5, 6.7)])
salt = result.compare_observations("molality", [(1, 2, 0.1)], by="position", species="Na+")
print(pairs["statistics"], salt["comparisons"])
```

`Database.curve` accepts one to six names and 2–201 points. Use `temperature_c` with pressure in bar as `fixed`, or `pressure_bar` with temperature in °C as `fixed`. Choose `G0`, `H0`, `S0`, `Cp0`, `V0` or `logK`. Check the returned unit and point errors. S° uses a numerical estimate of −(∂G°/∂T)ₚ when the evaluator omits entropy. The method field distinguishes a model value from a central, forward or backward difference. Formation log K uses base 10 and the stored reaction direction. Check the equation and reference conventions before comparing records. A missing or unbalanced reaction produces a gap.

A curve evaluates measurements at their own axis values, even between samples. A saved run uses only committed points. In `compare_observations` each row holds temperature in °C, pressure in bar and a measurement. Matching uses both coordinates rounded to nine decimal places. With `by="position"` the first two numbers are the one-based round and step, or row and column on a diagram. Up to 300 measurements are accepted. Ambiguous matches, failed cells and unavailable values are excluded from the statistics and retained in the comparison. Residuals are calculated minus observed. Use comparable units and the same physical quantity.

System metrics include `pH`, `Eh_V`, `water_activity`, `ionic_strength_molal`, `water_mass_kg`, `temperature_c` and `pressure_bar`. Supply an exact species name for `amount_mol`, `delta_amount_mol`, `activity`, `activity_coefficient` or aqueous solute `molality`. Mineral quantities are in mol.

`with_project` returns an independent simulation. In the desktop app, **File → Project and notes** displays `conditions` as Notes. The optional assumptions and limits are saved with those notes. The settings retain the actual calculations and database binding. Reuse a verified file with `Simulation.load` and inspect the planned points after edits. `find_projects` reads project metadata from `.ersim.json` files in the directory you choose. Pass `recursive=True` to include subdirectories and result folders. Review multiple candidates before loading one. It never runs embedded code.

## Trace sources and compare databases

The simulation API can inspect a local RTDB without writing either file. Use an exact species name from `db.search()`.

```python
from easyreaktoro import Database

db = Database("study.rtdb")
name = db.search()[0]["name"]
citations = [c for c in db.references() if any(s["name"] == name for s in c["species"])]
changes = db.history(name)
comparison = db.differences("other.rtdb")
fields = db.differences("other.rtdb", name=name)["fields"]
```

Each citation groups matching text and normalized DOI. Different table or page locators may produce several entries for one paper. History uses the record ID across renames and returns the newest entry first. Older databases may lack detailed changes. The comparison returns the incoming file revision and a classification per exact name. For a named comparison, `before` is the current value and `after` is the incoming value. A missing key means the field exists on only one side. Use the desktop preview to see the proposed merge and any additional dependencies.

## Share a database

In the database workspace choose **Actions → Export → Share a database copy (RTDB)**. Select all non-draft records or choose species. Review dependencies, citations and potentially private material. Parameters and ion sizes travel with the records. Notes, tags, source history and drafts are omitted. Calibration data is optional. Automated checks do not establish permission to distribute a dataset.

In Python call `review = db.share(names)` with a list of exact names, or omit the list for all active records. After review use `db.share(names, path="copy.rtdb", token=review["token"])`. Use the same calibration option in both calls. A changed selection requires a fresh preview. Each export receives a new database identity. The original remains unchanged. A full run directory contains a private input snapshot. Share only the intended files.

## Command line

```bash
python -m easyreaktoro search NaCl --official SUPCRT supcrtbl
python -m easyreaktoro validate Brine.ersim.json --official SUPCRT supcrtbl
python -m easyreaktoro preview Brine.ersim.json --official SUPCRT supcrtbl
python -m easyreaktoro run Brine.ersim.json --official SUPCRT supcrtbl --directory . --name Replay
python -m easyreaktoro result Replay
```

Use `--database study.rtdb` in place of the official database arguments. `check` reports database issues and `inspect` accepts one exact name. CLI commands emit JSON on success and return a nonzero status for errors or an incomplete run. Only use `--rebind` with an explicitly chosen and reviewed database.

## Build and test

Run `python scripts/build-python.py` from the project root with pip, setuptools and wheel installed. Both wheels are built offline under release/. To check portability, place exactly one copy of each wheel and scripts/verify-portability.py in an empty directory. Add the built EasyReaktoro.app to exercise the desktop bridge as well. Run `python -B verify-portability.py` from that directory in a Reaktoro environment without an installed copy of either package. The test uses disposable directories and an official database.

## Elements, run comparisons and database use

With the Brine run above, inspect the first round and check the inputs used to calculate it.

```python
page = result.element_profile("Na", cycle=1, offset=0, limit=201)
for pt in page["points"]:
    print(pt["step"], pt["molal"], pt["mg_kg_water"], pt["ppm_solution"])
comparison = result.compare_observations("ppm_solution", [(1, 1, 2300)], by="position", element="Na")
uses = db.usage("Na+", [settings, result.path])
print(uses["matches"], uses["unreadable"])
```

The saved stoichiometry includes solvent H and O. Use molal or mmolal for mol or mmol per kg water. The ppm_solution denominator includes all aqueous species. The solid_delta_mol field gives the amount of the element in the final solids minus its amount in the solids entering that point. For older runs without an element basis, rerun with the original database and settings. Controlled and conserved quantities remain in the comparison but do not contribute to error statistics. Check the number of independent observations before interpreting a score.

Pass another result directory or Results instance to `result.compare_runs(other, metric="molality", species="Na+", cycle=1)`. The calling run is the baseline for two to six runs. Compare the same one-based round and step, or row and column for diagrams. Review `changes`, actual conditions and warnings. A missing value or mismatched coordinate leaves `delta` empty.

Only the Python API offers an optional finite difference. Pass `parameter=change["key"]` for an entry with `numeric=True` in `changes`. Check `point["sensitivity"]` for ΔY/ΔX. It remains `None` for constrained values, zero input differences, changed T or P, other changed model inputs, or incompatible records or execution settings.

To include desktop drafts in a project search, pass `history_directory=folder` to `Simulation.find_projects`. Inspect `history` separately from `settings` and `unreadable`. Export the selected draft as a settings file in the desktop app before loading it. A usage check reads selected files or result directories without executing a custom solver. An unknown signature or custom calculation requires manual comparison.
