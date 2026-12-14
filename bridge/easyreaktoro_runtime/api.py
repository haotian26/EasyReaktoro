"""Public, data-first interface to the desktop simulation protocol."""
from __future__ import annotations

import copy
import json
import os
from pathlib import Path

from . import repository
from .distribution import bind, differences, selection
from .service import Service
from .simulation_jobs import database_source
from .simulation_program import prepare_program
from .simulation_storage import records
from .simulation_templates import load_settings
from .species_search import search_records


class Database:
    """A read-only snapshot. Never follows a path supplied in an imported simulation."""

    def __init__(self, path):
        self._service = Service()
        path = Path(path).expanduser().resolve(strict=True)
        self._id = self._service.open_rtdb(str(path))['handle_id']

    @property
    def _handle(self):
        return self._service.handle(self._id)

    @classmethod
    def official(cls, group, name):
        db = cls.__new__(cls)
        db._service = Service()
        db._id = db._service.open_official(group, name)['handle_id']
        return db

    @classmethod
    def default(cls):
        override = os.environ.get("EASYREAKTORO_DATABASE")
        if override:
            return cls(override)
        path = Path.home() / "Library/Application Support/com.hliu0242.easyreaktoro/settings.json"
        if path.is_file():
            spec = json.loads(path.read_text(encoding="utf-8")).get("default_database") or {}
            if spec.get("kind") == "rtdb":
                return cls(spec["path"])
            if spec.get("kind") == "official":
                return cls.official(spec["group"], spec["name"])
        raise ValueError("Choose a default database in EasyReaktoro or specify EASYREAKTORO_DATABASE.")

    def _check_revision(self):
        handle = self._handle
        if handle["kind"] == "rtdb" and repository.revision(handle["path"]) != handle["revision"]:
            raise RuntimeError("Database changed or was removed. Reopen it before running.")

    @property
    def source(self):
        self._check_revision()
        return database_source(self._handle)

    def search(self, query="", *, state="All", model="All", elements=()):
        self._check_revision()
        return copy.deepcopy(search_records(self._handle["records"], dict(
            query=query, state=state, model=model, elements=elements)))

    def inspect(self, name):
        """Return the record and direct and transitive thermodynamic links."""
        from .record_checks import links
        self._check_revision()
        return links(self._handle['records'], name)

    def curve(self, names, *, property, axis, start, stop, fixed, count=41, observations=(), target=None):
        """Sample a temperature (°C) or pressure (bar) axis. Observations are (axis value, measured)."""
        names = [names] if isinstance(names, str) else list(names)
        if target is None and len(names) == 1:
            target = names[0]
        return self._request("property_curve", names=names, property=property, axis=axis, start=start,
                             stop=stop, fixed=fixed, count=count, observations=list(observations),
                             target=names.index(target) if target is not None else None)

    def usage(self, name, paths):
        """Inspect explicit saved settings, histories or result folders without executing them."""
        return self._request("record_usage", name=name, paths=[str(Path(p).absolute()) for p in paths])

    def references(self):
        """Group equivalent citation text and DOI, keeping different spellings visible."""
        from .maintenance import bibliography
        self._check_revision()
        return bibliography(self._handle["records"])

    def history(self, name):
        """Recorded changes for one exact species in an RTDB. Newest first."""
        from .maintenance import timeline
        if self._handle["kind"] != "rtdb":
            raise ValueError("A personal RTDB is required for record history.")
        self._check_revision()
        sid = self.inspect(name)["record"]["id"]
        return timeline(self._handle, sid)

    def differences(self, path, *, name=None):
        """Compare this RTDB with another file without applying changes."""
        from .maintenance import compare_file, compare_records, changed_fields
        if self._handle["kind"] != "rtdb":
            raise ValueError("Open two RTDB files for database comparison.")
        self._check_revision()
        _, rows, revision = compare_file(self._handle, {"path": str(path)})
        current = self._handle["records"]
        items = compare_records(current, rows)
        self._check_revision()
        if name is None:
            return {"revision": revision, "items": items}
        if not any(item["name"] == name for item in items):
            raise ValueError("Unknown species name.")
        find = lambda records: next((row for row in records if row["name"] == name), None)
        return {"revision": revision, "fields": changed_fields(find(current), find(rows))}

    def check(self):
        self._check_revision()
        return self._service.record_issues(self._handle["records"])

    def share(self, names=None, *, path=None, token=None, include_calibration=False):
        """Review the selected records first. Supply the preview token and a new path to export."""
        from .portable import share
        self._check_revision()
        return share(self._handle, names=names, path=path, token=token, include_calibration=include_calibration)

    def evaluate(self, name, temperature_c, pressure_bar):
        self._check_revision()
        records = [r for r in self._handle["records"] if r["name"] == name]
        if len(records) > 1:
            raise ValueError(f"Ambiguous species name: {name}. Use a database with unique record names.")
        record = self._service.species(self._handle, {"name": name})
        return self._service.evaluate(self._handle, dict(species_id=record["id"],
            temperature_K=float(temperature_c)+273.15, pressure_Pa=float(pressure_bar)*1e5))

    def compare(self, names, *, temperature_c=None, pressure_bar=None):
        """Read exact records in order. At a supplied T/P retain individual calculation failures."""
        from .errors import BridgeError
        from .models import check_tp
        if isinstance(names, (str, bytes)):
            raise ValueError("Provide at least two distinct species names.")
        names = list(names)
        if not all(isinstance(n, str) and n.strip() for n in names) or len(set(names)) != len(names) or len(names) < 2:
            raise ValueError("Provide at least two distinct species names.")
        trial = temperature_c is not None or pressure_bar is not None
        if trial:
            if temperature_c is None or pressure_bar is None:
                raise ValueError("Supply both temperature_c and pressure_bar.")
            temperature = float(temperature_c) + 273.15
            pressure = float(pressure_bar) * 1e5
            check_tp(temperature, pressure)
        self._check_revision()
        selected = {}
        for row in self._handle["records"]:
            selected.setdefault(row["name"], []).append(row)
        for name in names:
            if len(selected.get(name, [])) != 1:
                raise ValueError(f"Missing or ambiguous species name: {name}")
        columns = []
        for name in names:
            args = dict(handle_id=self._id, species_id=selected[name][0]["id"])
            column = {"record": self._service.dispatch(dict(op="species.details", **args))}
            if trial:
                try:
                    column["evaluation"] = self._service.evaluate(self._handle, dict(
                        temperature_K=temperature, pressure_Pa=pressure, **args))
                except BridgeError as exc:
                    column["error"] = exc.response()["error"]
                except (ArithmeticError, ValueError, RuntimeError, ImportError) as exc:
                    column["error"] = {"code": "EVALUATION_FAILED", "diagnostic": str(exc)}
            columns.append(column)
        self._check_revision()
        return columns

    def _request(self, action, **kwargs):
        self._check_revision()
        return self._service.simulation_jobs.dispatch(self._service,
            dict(action=action, handle_id=self._id, **kwargs))


class Results:
    """Read saved results without evaluating programs or rewriting any files."""

    def __init__(self, path):
        self.path = Path(path).expanduser().resolve()
        if self.path.is_file():
            self.path = self.path.parent
        service = Service()
        try:
            self.status = service.simulation_jobs.open_run(self.path)
            self.metadata = json.loads((self.path / "metadata.json").read_text(encoding="utf-8"))
        finally:
            service.simulation_jobs.close()

    @property
    def complete(self):
        return (self.status['status'] == 'completed'
                and self.status['completed'] == self.status['total']
                and not self.metadata.get('failed_points')
                and not self.metadata.get('partial_results'))

    def element_profile(self, element, *, cycle=1, offset=0, limit=201):
        """A page of saved elemental inventories. Cycle and step are one-based."""
        from .analysis import element_profile
        from .simulation_index import PointIndex
        with PointIndex(self.path).read() as points:
            return element_profile(points, self.metadata, element, cycle=cycle, offset=offset, limit=limit)

    def compare_runs(self, *others, **options):
        """Compare with additional Results objects or result directories, using this run as baseline."""
        from .run_comparison import compare_runs
        return compare_runs([str(self.path), *(str(r.path if isinstance(r, Results) else r) for r in others)], **options)

    def compare_observations(self, metric, rows, *, by="conditions", species=None, element=None):
        """Pair measured values with saved points. Residual = calculated minus measured."""
        from .analysis import result_comparison
        from .simulation_index import PointIndex
        with PointIndex(self.path).read() as points:
            return result_comparison(points, metric, list(rows), by=by, species=species,
                                     element=element, metadata=self.metadata)

    def information(self):
        from .analysis import run_information
        from .simulation_index import PointIndex
        with PointIndex(self.path).read() as points:
            return run_information(points, self.status, self.metadata)

    def __iter__(self):
        return records(self.path)


class Simulation:
    """Use the same configuration, validation and isolated worker as EasyReaktoro."""

    def __init__(self, config, database=None):
        self.database = database if isinstance(database, Database) else (
            Database.default() if database is None else Database(database))
        self.config = copy.deepcopy(config)

    @classmethod
    def path(cls, *, name, species, inputs, points, activity_model, transfer,
             database=None, gas_model="ideal", **options):
        """Points are (°C, bar). transfer is 'independent', 'closed' or a phase:fraction map."""
        from .simulation_process import migrate_config
        if transfer in ("independent", "closed"):
            mode = "independent_points" if transfer == "independent" else "closed_path"
        elif isinstance(transfer, dict) and transfer and set(transfer) <= {"aqueous", "gas", "mineral"}:
            mode = "closed_path"
        else:
            raise ValueError("Specify independent, closed or fractions by phase.")
        cfg = migrate_config(dict(name=name, mode=mode, activity_model=activity_model,
            gas_model=gas_model, species=list(species),
            inputs=[dict(species=n, amount=a, unit=u) for n, a, u in inputs],
            points=[dict(label=f"P{i}", temperature_c=t, pressure_bar=p)
                    for i, (t,p) in enumerate(points, 1)]))
        if isinstance(transfer, dict):
            # Feed every phase at the start, then only the specified fractions.
            route = cfg['routes'][0]
            cfg['routes'] = [dict(route, id="carry-"+phase, phase=phase,
                                  fraction=transfer.get(phase, 0))
                             for phase in ("aqueous", "gas", "mineral")]
        allowed = {"bootstrap", "ion_size_overrides", "balance_tolerance_mol", "water_species",
                   "allow_database_defaults", "allow_recorded_assignments", "equilibrium_constraints"}
        if set(options) - allowed:
            raise ValueError(f"Unknown options: {sorted(set(options) - allowed)}")
        cfg.update(options)
        return cls(cfg, database)

    @classmethod
    def load(cls, path, database=None, *, rebind=False):
        """Read parameters statically. Custom solver code requires explicit desktop review."""
        if Path(path).suffix.lower() != ".json":
            raise ValueError("Load a data-only .ersim.json setting. Review notebooks separately.")
        saved = load_settings(path, size="full")
        if (saved.get('code_editor') or {}).get('dirty'):
            raise ValueError("Resolve the unsaved code draft in EasyReaktoro first.")
        cfg, _, execution = prepare_program(saved["config"], saved.get("code_editor"))
        if execution["mode"] != "standard":
            raise ValueError("Custom or different-version solver code. Review it in EasyReaktoro.")
        sim = cls(cfg, database)
        if not rebind:
            current = sim._source(cfg)
            changes = differences(saved.get("database"), current)
            if changes:
                raise ValueError(f"Check the database before using rebind=True: {changes}")
        return sim

    @staticmethod
    def find_projects(directory, *, name=None, recursive=False, history_directory=None):
        """Discover project settings and optional local desktop history without executing code.

        Only entries in "settings" can be passed to Simulation.load. History is
        sampled one level deep, even for recursive study searches. A history ID
        identifies a local draft to inspect or export from the desktop app.
        """
        from .analysis import project_info
        from .errors import BridgeError
        from .simulation_templates import load_settings

        def folder(value):
            path = Path(value).expanduser()
            if path.is_symlink():
                raise ValueError("Choose the directory itself, not a symbolic link.")
            root = path.resolve(strict=True)
            if not root.is_dir():
                raise NotADirectoryError(root)
            return root

        root = folder(directory)
        history = folder(history_directory) if history_directory is not None else None
        if name is not None and (not isinstance(name, str) or not name.strip()):
            raise ValueError("Use a project name or omit name to list all projects.")
        result = {"settings": [], "history": [], "unreadable": []}

        def failed(error):
            result["unreadable"].append(str(error.filename))

        def read_history(path):
            if path.stat().st_size > 16 * 1024 * 1024:
                raise ValueError("Oversized desktop history record.")
            doc = json.loads(path.read_text(encoding="utf-8"))
            if (not isinstance(doc, dict) or type(doc.get("version")) is not int or doc["version"] != 1
                    or doc.get("id") != path.stem or not 1 <= len(path.stem) <= 90
                    or not path.stem.isascii() or not all(c.isalnum() or c == "-" for c in path.stem)
                    or not isinstance(doc.get("updated_at"), str) or not doc["updated_at"].strip()
                    or not isinstance(doc.get("config"), dict) or not isinstance(doc.get("database"), dict)
                    or doc["database"].get("kind") not in ("rtdb", "official")):
                raise ValueError("Invalid desktop history record.")
            return doc

        def scan(base, kind):
            for parent, dirs, files in os.walk(base, onerror=failed, followlinks=False):
                dirs[:] = sorted(d for d in dirs if kind == "settings" and recursive
                                 and not d.startswith(".") and Path(parent) / d != history)
                for file in sorted(files):
                    if file.startswith(".") or not file.lower().endswith(".json"):
                        continue
                    if file.lower().endswith(".ersim.json") != (kind == "settings"):
                        continue
                    path = Path(parent) / file
                    try:
                        if path.is_symlink() or not path.is_file():
                            continue
                        local = kind == "history"
                        saved = read_history(path) if local else load_settings(path, size="full")
                        cfg = saved["config"]
                        project = project_info(cfg.get("project"))
                        if not project or (name and project["name"].strip().casefold() != name.strip().casefold()):
                            continue
                        db = saved.get("database") or {}
                        species = cfg.get("species")
                        if (not isinstance(db, dict) or not isinstance(species, list)
                                or not all(isinstance(s, str) and s.strip() for s in species)
                                or len(species) != len(set(species))):
                            raise ValueError("Invalid project metadata.")
                        row = dict(type=kind, path=str(path), project=project, name=cfg.get("name"),
                                   species=species, activity_model=cfg.get("activity_model"),
                                   database={k: db[k] for k in ("kind", "id", "name", "records_sha256") if k in db},
                                   has_code_editor=bool(saved.get("code_editor")))
                        if local:
                            row.update(id=saved["id"], updated_at=saved["updated_at"])
                        result[kind].append(row)
                    except (OSError, ValueError, TypeError, KeyError, RecursionError, BridgeError):
                        result["unreadable"].append(str(path))

        scan(root, "settings")
        if history is not None:
            scan(history, "history")
        return result

    def with_project(self, name, *, assumptions=None, conditions=None, limits=None, project_id=None):
        """Create an independent study configuration with the current model and exact species."""
        from uuid import uuid4
        from .analysis import project_info
        old = self.config.get("project") or {}
        same = old.get("name") == name and project_id in (None, old.get("id"))
        if project_id is None:
            project_id = old.get("id") if same else uuid4().hex
        notes = dict(assumptions=assumptions, conditions=conditions, limits=limits)
        project = project_info(dict(name=name, id=project_id, **{
            k: value if value is not None else old.get(k, "") if same else ""
            for k, value in notes.items()}))
        return type(self)({**self.config, "project":project}, self.database)

    def _source(self, cfg):
        db = self.database
        source = bind(db.source, db._handle["records"], cfg)
        source.pop("path", None)
        return source

    def validate(self):
        plan = self.database._request("validate", config=self.config)
        cfg = plan["config"]
        plan["database"] = self._source(cfg)
        hashes = plan["database"].get("calculations") or selection(self.database._handle["records"], cfg)
        plan["dependencies"] = sorted(set(hashes) - set(cfg["species"]))
        return plan

    def preview(self):
        """Iterate effective conditions, rule assignments and transfers without solving."""
        from .simulation_loops import LoopPlan, execution_shape
        from .simulation_reactions import reaction_routes
        from .simulation_process import actual_point, effective_routes
        from .simulation_constraints import active_at, constraint_value
        cfg = self.validate()["config"]
        if cfg.get("calculation_type") == "predominance":
            from .simulation_diagram import axis_values, grid_conditions
            d = cfg["diagram"]
            xs = axis_values(d["x"])
            for iy, y in enumerate(axis_values(d["y"])):
                for ix, x in enumerate(xs):
                    values = grid_conditions(d, x, y)
                    yield dict(x=x, y=y, row=iy+1, column=ix+1,
                               temperature_c=values[("temperature","")], pressure_bar=values[("pressure","")],
                               conditions=[dict(variable=k[0], subject=k[1], value=v) for k,v in values.items()])
            return
        plan = LoopPlan(cfg) if cfg.get("schedule") or cfg.get("loops") else None
        positions, rounds = execution_shape(cfg)
        indices = ({f'loop-{i+1}': i for i in range(positions)} if plan else
                   {p["id"]: i for i, p in enumerate(cfg["points"])})
        for outer in range(rounds):
            for inner in range(positions):
                if hasattr(plan, "active") and not plan.active(outer, inner):
                    continue
                point = plan.point(outer, inner) if plan else actual_point(cfg["points"][inner], outer)
                routes = plan.routes(outer, inner) if plan else reaction_routes(cfg, outer, inner)
                incoming = []
                for route, origin, factor in effective_routes(routes, outer, inner, indices):
                    item = dict(phase=route["phase"], fraction=factor)
                    if route["phase"] == "species":
                        item["species"] = list(route["species"])
                    if origin is None:
                        item.update(source="material", material_id=route["material_id"])
                    else:
                        item.update(source="output", round=origin[0]+1, position=origin[1]+1)
                    incoming.append(item)
                targets = [dict(id=row["id"], kind=row["kind"], value=constraint_value(row, plan, outer, inner))
                           for row in cfg.get("equilibrium_constraints", [])
                           if active_at(row, outer, inner, rounds, positions)]
                yield dict(round=outer+1, position=inner+1, temperature_c=point['temperature_c'],
                           pressure_bar=point['pressure_bar'], pressure_mode=point['pressure_mode'],
                           assignments=list(plan.assignments(outer, inner)) if plan else [],
                           constraints=targets, routes=incoming)

    def save(self, path):
        """Write new portable UI settings, without executable code or absolute database paths."""
        path = Path(path).expanduser()
        if not path.name.lower().endswith(".ersim.json"):
            raise ValueError("Use a .ersim.json file")
        plan = self.validate()
        payload = dict(format="easyreaktoro-simulation", schema_version=2,
                       config=plan["config"], database=plan["database"])
        data = json.dumps(payload, ensure_ascii=False, allow_nan=False)
        with path.open("x", encoding="utf-8") as stream:
            stream.write(data)
        return path

    def run(self, directory, *, name=None, timeout=None):
        """Create a new result folder in directory. A partial calculation is never a success."""
        plan = self.validate()
        jobs = self.database._service.simulation_jobs
        status = self.database._request("start", config=plan["config"],
            directory=str(directory), result_name=name)
        identity = status["job_id"]
        try:
            jobs.job(identity)["process"].wait(timeout=timeout)
            status = jobs.status(identity)
        finally:
            jobs.close()
        result = Results(status["output_path"])
        if not result.complete or status['completed'] != plan['total']:
            raise RuntimeError(f"{result.path}: {status.get('diagnostic') or status.get('message')}")
        return result
