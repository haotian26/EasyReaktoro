"""Saved runs as independent sampled paths or matched one-based comparisons."""
from __future__ import annotations

import os
from pathlib import Path
from .analysis import ELEMENT, SPECIES, SUMMARY, check, control_reason, finite, run_information
from .elements import element_point
from .errors import BridgeError
from .simulation_jobs import Jobs

UNITS = {**SUMMARY, **SPECIES, **ELEMENT}
MAX_LENGTH = 20000
NO_VALUES = "所选结果在该轮没有可用的指标值。"
NO_PAIRS = "所选结果在该轮没有可配对的横纵轴数值。"
INCOMPATIBLE = "所选结果中的相态或指标单位不一致。"
INVALID_QUANTITY = "请选择可叠加的指标。"


def _fields(config):
    """Expose changes using JSON pointers. Compare like inputs in like units."""
    fields, inputs = {}, {}
    units = {(m["id"], i["species"]): i["unit"] for m in config.get("materials", []) for i in m["inputs"]}

    def walk(node, path, context):
        if isinstance(node, dict):
            target = node.get("target")
            if isinstance(target, dict):
                context = (target.get("kind"), target.get("species"), target.get("material_id"),
                           target.get("constraint_id"), target.get("route_id"), target.get("field"),
                           units.get((target.get("material_id"), target.get("species"))))
            if "amount" in node and "species" in node:
                context += ("amount", node["species"], node.get("unit"))
            elif "inputs" in node and "id" in node:
                context = (node["id"],)
            elif "fraction" in node and "source" in node:
                context = ("fraction", node["source"], node.get("phase"), node.get("material_id"))
            elif node.get("kind") in ("ph", "fugacity") and "value" in node:
                context = (node["kind"], node.get("species"), node.get("titrant"))
            elif "variable" in node:
                context = ("axis", node["variable"], node.get("species"), node.get("material_id"))
            for k, value in node.items():
                if not path and k in ("name", "template_source", "import_provenance"):
                    continue
                walk(value, path + "/" + k.replace("~", "~0").replace("/", "~1"), context)
        elif isinstance(node, list):
            for index, value in enumerate(node):
                walk(value, path + "/" + str(index), context)
        else:
            check(node is None or isinstance(node, (str, bool)) or finite(node))
            fields[path] = node
            key = path.rsplit("/", 1)[-1]
            if (finite(node) and not path.startswith("/project/") and key not in
                    {"schema_version", "version", "count", "rounds", "positions", "cycles", "lag", "passes"}
                    and not any(s in path for s in ("/positions/", "/rounds/", "/axis_history/"))):
                inputs[path] = context
    walk(config, "", ())
    return fields, inputs


def _identity(metadata):
    if metadata.get("diagram"):
        d = metadata["diagram"]
        return ("diagram", [{k: d[kind].get(k) for k in ("variable", "species", "material_id", "unit")}
                            for kind in ("x", "y")])
    axes = metadata.get("loop_axes") or {}
    return ("path", [(axes.get(k, {}).get("target"), axes.get(k, {}).get("unit") or "")
                     for k in ("inner", "outer")])


def _sample(points, index, metadata, metric, species, element, *, record=None, phases=None):
    q = points.summary[index]
    sample = {k: q.get(k) if finite(q.get(k)) else None for k in
              ("temperature_c", "pressure_bar", "diagram_x", "diagram_y", "inner_value", "outer_value")}
    sample.update(value=None, run_index=q["run_index"])
    if q.get("diagram_status") == "failed" or q.get("status") == "failed":
        return dict(sample, error="failed")
    if record is None:
        record = points.record(index)
    if phases is not None and any(q.get(k) in (False, "false", "False", "0")
                                  for k in ("success", "succeeded", "converged", "solver_success")):
        return dict(sample, error="failed")
    sample["controlled"] = control_reason(record, metadata, metric, species, element)
    if species:
        matches = [s for s in record["species"] if s["species"] == species]
        if len(matches) != 1:
            return dict(sample, error="ambiguous" if matches else "missing")
        selected = matches[0]
        if phases is not None:
            phase = selected.get("phase_type")
            if phase not in ("aqueous", "mineral", "gas") or selected.get("run_index") != q["run_index"]:
                return dict(sample, error="missing")
            basis = metadata.get("element_basis") or {}
            check(phase == phases.setdefault(species, phase), INCOMPATIBLE)
            if basis.get("version") == 1:
                check((basis.get("species") or {}).get(species, {}).get("phase") == phase, INCOMPATIBLE)
            if metric == "molality" and (phase != "aqueous" or species == basis.get("water_species")):
                return dict(sample, error="missing")
        value = selected.get(metric)
    elif element:
        value = element_point(record, metadata, element).get(metric)
    else:
        value = q.get(metric)
    if not finite(value):
        return dict(sample, error="missing")
    return dict(sample, value=value)


def _read(path, cycle, metric, species, element, *, overlay=False, x_quantity=None):
    manager = Jobs()
    status = manager.open_run(path)
    job = manager.job(status["job_id"])
    with manager.indexed_points(job) as points:
        metadata = manager.result_metadata(job, points)
        info = run_information(points, status, metadata)
        source = metadata.get("database") or status.get("source") or {}
        if overlay:
            check(not info["diagram"] and not metadata.get("diagram"), "主图叠加仅支持反应路径结果。")
            check(isinstance(status["name"], str) and isinstance(status["job_id"], str) and
                  isinstance(info["versions"], dict) and isinstance(source.get("calculations") or {}, dict),
                  "请检查结果文件夹是否完整、可读。")
        else:
            fields, inputs = _fields(metadata["config"])
        elements = info["elements"]
        info.update(id=status["job_id"], name=status["name"], file_revision=source.get("file_sha256"),
                    program=(metadata.get("execution") or {}).get("sha256"),
                    partial=info["status"] != "completed" or info["saved"] != info["total"] or bool(info["failed"]))
        cycles, positions = set(), {}
        if overlay:
            check(len(points.summary) <= MAX_LENGTH, "请检查结果文件夹是否完整、可读。")
        for index, q in enumerate(points.summary):
            step, current = q["step"], q["pass"]
            check(all(type(v) is int and 1 <= v <= MAX_LENGTH for v in (step, current)))
            cycles.add(current)
            if current == cycle:
                positions[step] = index if step not in positions else None
        if overlay:
            check(cycle in cycles, "所选轮次或行没有已保存的点。")
            samples, phases = _overlay_points(points, metadata, positions, cycle, info,
                                              (metric, species, element), x_quantity)
            return dict(info=info, samples=samples, phases=phases, hashes=source.get("calculations") or {})
        samples = {}
        for step, index in positions.items():
            if index is None:
                samples[step] = dict(value=None, error="ambiguous")
            elif element and element not in elements:
                samples[step] = dict(value=None, error="missing")
            else:
                samples[step] = _sample(points, index, metadata, metric, species, element)
    return dict(info=info, cycles=cycles, samples=samples, fields=fields, inputs=inputs, axes=_identity(metadata),
                hashes=source.get("calculations") or {})


def _changes(runs):
    changes = []
    for key in sorted(set().union(*(r["fields"] for r in runs))):
        values = [r["fields"].get(key) for r in runs]
        if all(v == values[0] and isinstance(v, bool) == isinstance(values[0], bool) for v in values):
            continue
        context = runs[0]["inputs"].get(key)
        selectable = context is not None and any(
            r["inputs"].get(key) == context and v != values[0] for r, v in zip(runs[1:], values[1:]))
        changes.append(dict(key=key, values=values, numeric=selectable, context=context if selectable else None))
    return changes


def _difference(a, b):
    if finite(a) and finite(b) and finite(a-b):
        return a-b


def _run_warnings(run, base):
    info, ref = run["info"], base["info"]
    warnings = []
    if run["hashes"] != base["hashes"] or info["revision"] != ref["revision"] or info["database"] != ref["database"]:
        warnings.append("database")
    if not (info["revision"] and ref["revision"]) and not (run["hashes"] and base["hashes"]):
        warnings.append("unverified")
    if info["runtime"] != ref["runtime"] or info["versions"].get("engine") != ref["versions"].get("engine"):
        warnings.append("runtime")
    if info["execution"] != ref["execution"] or "custom" in (info["execution"], ref["execution"]):
        warnings.append("execution")
    return warnings


def _compare(run, base, changes, index, parameter, steps):
    info = run["info"]
    changed = [c["key"] for c in changes if c["values"][index] != c["values"][0]]
    hashes = sorted(k for k in run["hashes"].keys() | base["hashes"].keys()
                    if run["hashes"].get(k) != base["hashes"].get(k))
    warnings = _run_warnings(run, base) if index else []
    if index and any(not k.startswith("/project/") and k != parameter for k in changed):
        warnings.append("other_inputs")
    if info["partial"]:
        warnings.append("partial")
    x, dx = None, None
    if parameter and run["inputs"].get(parameter) == base["inputs"][parameter]:
        x = run["fields"][parameter]
        dx = _difference(x, base["fields"][parameter])
    if parameter and index and not dx:
        warnings.append("no_delta")
    samples, condition_count = [], 0
    for step in steps:
        point = run["samples"].get(step, dict(value=None, error="unmatched"))
        reference = base["samples"].get(step, {})
        delta = slope = None
        condition_change = False
        if point.get("value") is not None and reference.get("value") is not None:
            condition_change = any(reference.get(k) != point.get(k) for k in ("temperature_c", "pressure_bar"))
            condition_count += int(condition_change)
            coords = ("diagram_x", "diagram_y") if info["diagram"] else ("outer_value", "inner_value")
            if any(reference.get(k) != point.get(k) or (info["diagram"] and point.get(k) is None)
                   for k in coords):
                point = dict(point, error="axis")
            else:
                delta = _difference(point["value"], reference["value"])
                if point.get("controlled") or reference.get("controlled"):
                    point = dict(point, constrained_pair=True)
                elif (dx and delta is not None and finite(delta / dx)
                      and not condition_change and "other_inputs" not in warnings
                      and "runtime" not in warnings and "execution" not in warnings and not hashes):
                    slope = delta / dx
        samples.append(dict(point, x=step, delta=delta, sensitivity=slope, different_tp=condition_change))
    if condition_count:
        warnings.append("different_tp")
    if any(p.get("controlled") or p.get("constrained_pair") for p in samples):
        warnings.append("controlled")
    return dict(**info, changed=changed, changed_species=hashes, warnings=warnings, input=x,
                input_delta=dx, different_tp=condition_count, points=samples)


def _valid_quantity(metric, species, element):
    return (isinstance(metric, str) and metric in UNITS and
            (isinstance(species, str) and species.strip() if metric in SPECIES else species is None) and
            (isinstance(element, str) and element.strip() if metric in ELEMENT else element is None))


def _read_runs(paths, cycle, metric, species, element, *, overlay=False, x_quantity=None):
    check(isinstance(paths, (tuple, list)) and 2 <= len(paths) <= 6 and
          all(isinstance(p, (str, os.PathLike)) and str(p).strip() for p in paths),
          "请选择 2 至 6 个不同的结果文件夹。")
    check(type(cycle) is int and 1 <= cycle <= MAX_LENGTH)
    check(_valid_quantity(metric, species, element),
          INVALID_QUANTITY if overlay else "请检查数值、单位和数据列。")
    try:
        roots = [Path(p).expanduser().resolve(strict=True) for p in paths]
        check(all(p.is_dir() for p in roots) and len(set(roots)) == len(roots),
              "请选择 2 至 6 个不同的结果文件夹。")
        return [_read(p, cycle, metric, species, element, overlay=overlay, x_quantity=x_quantity) for p in roots]
    except (AttributeError, IndexError, KeyError, TypeError, ValueError, OSError, OverflowError, RuntimeError) as exc:
        raise BridgeError("SIMULATION_FILE", "error.simulationInput", "请检查结果文件夹是否完整、可读。") from exc


def _check_quantity(metadata, info, quantity, diagnostic):
    metric, species, element = quantity
    check(not element or element in info["elements"], diagnostic)
    check(not species or isinstance(info["species"], list) and info["species"].count(species) == 1, diagnostic)
    fields = metadata.get("field_info") or {}
    check(isinstance(fields, dict), INCOMPATIBLE)
    if metric in fields:
        descriptor = fields[metric]
        check(isinstance(descriptor, list) and len(descriptor) == 3 and
              isinstance(descriptor[2], str) and
              (descriptor[2] or "1").replace("₂", "2") == UNITS[metric].replace("₂", "2"), INCOMPATIBLE)


def _overlay_points(points, metadata, positions, cycle, info, y, x):
    """Retain file order and gaps. Repeated T/P values are valid, duplicate step IDs are not."""
    _check_quantity(metadata, info, y, NO_PAIRS if x else NO_VALUES)
    if x:
        _check_quantity(metadata, info, x, NO_PAIRS)
    samples, phases = [], {}
    for index, row in enumerate(points.summary):
        if row["pass"] != cycle:
            continue
        step = row["step"]
        if samples and abs(step - samples[-1]["step"]) > 1:
            # One break is sufficient even for a large gap in custom output.
            prev = samples[-1]["step"]
            samples.append(dict(step=prev + (1 if prev < step else -1), temperature_c=None,
                                pressure_bar=None, value=None, error="unmatched"))
        if positions[step] is None:
            samples.append(dict(step=step, temperature_c=None, pressure_bar=None, value=None, error="ambiguous"))
        else:
            record = points.record(index)
            sample = _sample(points, index, metadata, *y, record=record, phases=phases)
            fields = ("temperature_c", "pressure_bar", "value", "controlled", "error")
            current = dict(step=step, **{k: sample[k] for k in fields if k in sample})
            if x:
                other = sample if x == y else _sample(points, index, metadata, *x, record=record, phases=phases)
                current["x_value"] = other["value"]
                if "error" in other:
                    current["x_error"] = other["error"]
            samples.append(current)
    if x:
        for sample in samples:
            sample.setdefault("x_value", None)
        check(any(s["value"] is not None and s["x_value"] is not None for s in samples), NO_PAIRS)
    else:
        check(any(s["value"] is not None for s in samples), NO_VALUES)
    return samples, phases


def overlay_runs(paths, *, metric=None, species=None, element=None, cycle=1, x_quantity=None):
    """Supply independent curves, never reusing the main run's X or calculating differences."""
    x = None
    if x_quantity is not None:
        check(isinstance(x_quantity, dict) and x_quantity.keys() <= {"metric", "species", "element"},
              INVALID_QUANTITY)
        x = (x_quantity.get("metric"), x_quantity.get("species"), x_quantity.get("element"))
        check(_valid_quantity(*x), INVALID_QUANTITY)
    base, *others = _read_runs(paths, cycle, metric, species, element, overlay=True, x_quantity=x)
    # Copies have the same persistent ID. They cannot identify independent series.
    check(len({r["info"]["id"] for r in [base, *others]}) == 1 + len(others),
          "所选文件夹包含同一次模拟的副本，请选择不同的计算结果。")
    runs = []
    for run in others:
        info, samples = run["info"], run["samples"]
        check(run["phases"] == base["phases"], INCOMPATIBLE)
        warnings = _run_warnings(run, base)
        if info["partial"] or any(p.get("error") or p.get("x_error") for p in samples):
            warnings.append("partial")
        if any(p.get("controlled") for p in samples):
            warnings.append("controlled")
        runs.append(dict(id=info["id"], name=info["name"], warnings=warnings, points=samples))
    result = dict(metric=metric, unit=UNITS[metric], cycle=cycle, runs=runs)
    if x:
        result["x_unit"] = UNITS[x[0]]
    return result


def compare_runs(paths, *, metric="pH", species=None, element=None, cycle=1, parameter=None):
    """Return saved values, run minus baseline and optional ΔY/ΔX by position.

    The first path is the baseline. Set parameter explicitly to a JSON pointer
    with numeric=True in changes. Slopes require matching T, P, records, runtime and other model inputs.
    """
    runs = _read_runs(paths, cycle, metric, species, element)
    base = runs[0]
    check(all(r["axes"] == base["axes"] and r["info"]["diagram"] == base["info"]["diagram"] for r in runs),
          "坐标类型不同，请选择路径或坐标轴一致的结果。")
    cycles = sorted(set().union(*(r["cycles"] for r in runs)))
    check(cycle in cycles, "所选轮次或行没有已保存的点。")
    steps = range(1, max(max(r["samples"], default=0) for r in runs)+1)
    changes = _changes(runs)
    if parameter is not None:
        check(isinstance(parameter, str) and any(c["key"] == parameter and c["numeric"] for c in changes),
              "请选择有变化且单位一致的数值输入。")
    return dict(metric=metric, unit=UNITS[metric], cycle=cycle, cycles=cycles, parameter=parameter,
                diagram=base["info"]["diagram"], changes=changes,
                runs=[_compare(r, base, changes, i, parameter, steps) for i, r in enumerate(runs)])
