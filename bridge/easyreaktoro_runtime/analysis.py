"""Read-only property sweeps and comparisons with independent observations."""
from __future__ import annotations

from collections import defaultdict
import math
from . import models
from .elements import element_list, element_point
from .distribution import verify_revision
from .errors import BridgeError, require

ELEMENT = {"dissolved_mol": "mol", "molal": "mol/kg H₂O", "mmolal": "mmol/kg H₂O",
           "mg_kg_water": "mg/kg H₂O", "ppm_solution": "ppm (mg/kg solution)", "solid_mol": "mol",
           "gas_mol": "mol", "total_mol": "mol", "solid_delta_mol": "mol"}
PROPERTIES = {"G0": "J/mol", "H0": "J/mol", "S0": "J/mol/K", "Cp0": "J/mol/K", "V0": "m³/mol", "logK": "1"}
SUMMARY = {"pH": "1", "Eh_V": "V", "water_activity": "1", "ionic_strength_molal": "mol/kg H₂O",
           "water_mass_kg": "kg", "temperature_c": "°C", "pressure_bar": "bar"}
SPECIES = {"molality": "mol/kg H₂O", "activity": "1", "activity_coefficient": "1",
           "amount_mol": "mol", "delta_amount_mol": "mol"}


def check(condition, diagnostic="请检查数值、单位和数据列。"):
    require(condition, "ANALYSIS_INPUT", "error.simulationInput", diagnostic)


def finite(x):
    return type(x) in (int, float) and abs(x) <= 1.7976931348623157e308 and math.isfinite(x)


def observations(rows, width):
    check(isinstance(rows, list) and len(rows) <= 300)
    for row in rows:
        check(isinstance(row, (tuple, list)) and len(row) == width and all(finite(x) for x in row))
    return rows


def statistics(rows):
    matched = [x for x in rows if x.get("residual") is not None]
    values = [x["residual"] for x in matched if not x.get("controlled")]
    result = {"matched": len(matched), "unmatched": len(rows)-len(matched),
              "controlled": len(matched)-len(values), "scored": len(values)}
    if values:
        n = len(values)
        scale = max(map(abs, values)) or 1.
        result.update(bias=math.fsum(v/scale for v in values)/n*scale,
                      mae=math.fsum(abs(v)/scale for v in values)/n*scale,
                      rmse=math.sqrt(math.fsum((v/scale)**2 for v in values)/n)*scale)
    return result


def residual(row, value):
    if finite(value) and finite(value-row["observed"]):
        row.update(predicted=value, residual=value-row["observed"])
    else:
        row.setdefault("error", "missing")
    return row


def reaction_terms(record):
    internal = (record.get("reaction") or {}).get("reactants") or {}
    extra = record["model"].get("auxiliary_reactants", [])
    return [(n, c) for n, c in internal.items()] + [(x["name"], x["coefficient"]) for x in extra]


def reaction_name(record):
    terms = reaction_terms(record)
    if not terms:
        return ""
    def side(sign):
        return [("" if abs(c) == 1 else f"{abs(c):g} ") + n for n, c in terms if c * sign > 0]
    return " + ".join(side(1)) + " → " + " + ".join([record["name"], *side(-1)])


def validate_equation(record, index):
    """Reject missing/ambiguous references and unbalanced formation reactions."""
    from .record_checks import _external_term
    terms = []
    for name, coefficient in (record.get("reaction") or {}).get("reactants", {}).items():
        check(len(index.get(name, [])) == 1 and name != record["name"], "反应参考物种缺失或不唯一。")
        terms.append((index[name][0], coefficient))
    for term in record["model"].get("auxiliary_reactants", []):
        terms.append(_external_term(term))
    check(terms and all(finite(k) and k and r.get("composition") and not r.get("disabled") for r,k in terms)
          and record.get("composition"), "此记录没有完整的形成反应。")
    balance = defaultdict(float)
    for row, coefficient in [*terms, (record, -1)]:
        for element, n in row["composition"].items():
            balance[element] += n * coefficient
    check(all(abs(n) < 1e-7 for n in balance.values()) and
          abs(sum(r["charge"] * c for r,c in terms) - record["charge"]) < 1e-7, "反应的组成或电荷不守恒。")


def property_value(evaluate, record, index, key, t, p):
    values = evaluate(record, t, p)
    if key == "S0" and not finite(values.get("S0")):
        # Formation G and H can have different reference offsets. Differentiate
        # G at fixed P instead of subtracting separately referenced quantities.
        dt = min(max(0.01, t*1e-4), t/4)
        low, high = (record.get("valid_tp") or {}).get("temperature_K") or (0, math.inf)
        dt = min(dt, (high-low)/4)
        check(dt > 0 and t+dt != t)
        g = lambda k: evaluate(record, k, p)["G0"]
        if t-dt < low:
            return (3*values["G0"]-4*g(t+dt)+g(t+2*dt))/(2*dt), "forward"
        if t+dt > high:
            return (-3*values["G0"]+4*g(t-dt)-g(t-2*dt))/(2*dt), "backward"
        return (g(t-dt)-g(t+dt))/(2*dt), "central"
    if key != "logK":
        return values.get(key), "model"
    model = record["model"]
    # Both MRB implementations use pK of dissociation, equal to log10 K for
    # the forward formation reaction. Retain the saved reference conventions.
    if model.get("type") == "modified-ryzhenko-bryzgalin":
        return models.evaluate(model, t, p)["properties"]["pK"], "formation"
    if model.get("type") == "converted-standard-state" and model.get("kind") == "mrb":
        from .converted_equations import mrb_pk
        params = model["parameters"]
        return mrb_pk(t,p,params["pK0"],params["Azz"],params["Bzz"]), "formation"
    check(not model.get("auxiliary_reactants") and not model.get("reference_evaluators"))
    delta = values["G0"] - math.fsum(c * evaluate(index[n][0],t,p)["G0"] for n,c in reaction_terms(record))
    return -delta/(models.R*t*math.log(10)), "formation"


def reaction_comparison(records, lines):
    """Compare formation of one mole of the product, preserving signed terms.
    Compatible here only means matching recorded conventions, not structural identity.
    """
    if any(not line["reaction"] for line in lines):
        return "invalid"
    if len(records) == 1:
        return "single"
    def signature(record):
        model = record["model"]
        reaction = record.get("reaction") or {}
        extra = model.get("auxiliary_reactants", [])
        # Match every reference, including native snapshots and special water evaluators.
        refs = (model.get("reference_evaluators", {}), (model.get("parameters") or {}).get("reference_offsets", {}),
                sorted((term["name"], term["native_yaml"]) for term in extra),
                [obj.get(k) for obj in (record, model, reaction)
                 for k in ("standard_state", "reference_state", "convention", "direction")])
        return ((record.get("state"), record["composition"], record["charge"]),
                sorted(reaction_terms(record)), refs)
    signatures = [signature(r) for r in records]
    for j, reason in enumerate(("product", "reaction", "reference")):
        if any(s[j] != signatures[0][j] for s in signatures[1:]):
            return reason
    return "aligned"


def curve(service, handle, args):
    """One common T or P grid. Re-evaluate each observation at its exact condition."""
    verify_revision(handle)
    ids, names = args.get("ids"), args.get("names")
    index = defaultdict(list)
    for row in handle["records"]:
        index[row["name"]].append(row)
    check(isinstance(names,list) and 1 <= len(names) <= 6 and all(isinstance(n,str) and n for n in names))
    if ids is None:
        check(len(set(names)) == len(names) and all(len(index[n]) == 1 for n in names), "记录已改变，请重新选择。")
        ids = [index[n][0]["id"] for n in names]
    check(isinstance(ids,list) and len(ids) == len(names) and all(isinstance(i,str) and i for i in ids)
          and len(set(ids)) == len(ids))
    selected = [service.species(handle, {"species_id": i}) for i in ids]
    check([x["name"] for x in selected] == names, "记录已改变，请重新选择。")
    key, axis = args.get("property"), args.get("axis")
    start, stop, fixed, count = [args.get(k) for k in ("start","stop","fixed","count")]
    check(isinstance(key,str) and key in PROPERTIES and axis in ("temperature_c","pressure_bar"))
    check(type(count) is int and 2 <= count <= 201 and all(finite(x) for x in (start,stop,fixed))
          and start != stop and finite(stop-start), "请输入不同的起止值、固定条件和 2 至 201 个采样点。")
    observed = observations(args.get("observations", []), 2)
    target = args.get("target", 0 if len(selected) == 1 else None)
    check((target is None and not observed) or (type(target) is int and 0 <= target < len(selected)), "请选择实测数据对应的记录。")
    grid = [start+(stop-start)*(i/(count-1)) for i in range(count-1)] + [stop]
    check(len(set(grid)) == count)
    def conditions(x):
        return (x, fixed) if axis == "temperature_c" else (fixed, x)
    for x in [*grid, *(a for a,_ in observed)]:
        tc, bar = conditions(x)
        check(tc > -273.15 and bar > 0 and finite(bar*1e5), "温度须高于绝对零度，压力须大于零。")
    def evaluate(row,t,p):
        return service.evaluate(handle, {"species_id":row["id"], "temperature_K":t, "pressure_Pa":p})["properties"]
    output, comparisons = [], []
    for i,record in enumerate(selected):
        failure = None
        equation = ""
        if key == "logK":
            try:
                validate_equation(record, index)
                equation = reaction_name(record)
            except Exception as e:
                failure = str(e)
        cache = {}
        def point(x):
            if x not in cache:
                tc, bar = conditions(x)
                row = {"x": x, "temperature_c": tc, "pressure_bar": bar, "value": None}
                try:
                    check(not failure, failure)
                    value, method = property_value(evaluate, record, index, key, tc+273.15, bar*1e5)
                    check(finite(value), "该条件下没有有效数值。")
                    row.update(value=value, method=method)
                except Exception as e:
                    row["error"] = ("超出记录的温压范围。" if isinstance(e, BridgeError)
                                    and e.code == "TP_OUT_OF_RANGE" else str(e)[:360] or "该条件下没有有效数值。")
                cache[x] = row
            return cache[x]
        points = [point(x) for x in grid]
        output.append(dict(name=record["name"], id=record["id"], reaction=equation, points=points))
        if observed and i == target:
            comparisons = [residual({**point(x), "observed": y}, point(x)["value"]) for x,y in observed]
    verify_revision(handle)
    return dict(axis=axis, property=key, unit=PROPERTIES[key], series=output, comparisons=comparisons,
                target=target, statistics=statistics(comparisons), fixed=fixed,
                reaction_comparison=reaction_comparison(selected, output) if key == "logK" else None)


def project_info(value):
    """Optional project notes belong to the settings, never to the RTDB."""
    if value is None:
        return
    fields = {"id": 96, "name": 100, "assumptions": 4000, "limits": 4000, "conditions": 4000}
    check(isinstance(value,dict) and set(value) <= fields.keys() and
          all(isinstance(s,str) and len(s) <= fields[k] and "\0" not in s for k,s in value.items()) and
          value.get("id","").strip() and value.get("name","").strip(), "项目名称或说明无效。")
    return dict(value)


def element_profile(points, metadata, element, *, cycle=1, offset=0, limit=201):
    """Limit work even for very large jobs. Preserve failed points in their original order."""
    check(isinstance(element, str) and element in element_list(metadata), "当前结果没有该元素的组成记录。")
    check(type(cycle) is int and cycle > 0 and type(offset) is int and offset >= 0
          and type(limit) is int and 1 <= limit <= 201)
    indices = [i for i, q in enumerate(points.summary) if q["pass"] == cycle]
    positions = [points.summary[i]["step"] for i in indices]
    check(all(type(x) is int and x>0 for x in positions) and all(a<b for a,b in zip(positions,positions[1:])),
          "位置重复或顺序异常，无法绘制唯一的元素路径。")
    check(offset < len(indices), "该轮次或位置没有已保存的结果。")
    rows = []
    for i in indices[offset:offset+limit]:
        q = points.summary[i]
        row = element_point(points.record(i), metadata, element)
        row.update({k:q.get(k) for k in ("pass", "step", "run_index", "temperature_c", "pressure_bar",
                                          "diagram_x", "diagram_y", "diagram_status")})
        rows.append(row)
    return dict(element=element, cycle=cycle, offset=offset, total=len(indices), points=rows, units=ELEMENT)


def control_reason(record, metadata, metric, species, element):
    # Use the conditions actually applied at this point. A saved draft may
    # include inactive axes and a pH titration limited to a subset of steps.
    if metric in ("temperature_c", "pressure_bar"):
        return "condition"
    basis = metadata.get("element_basis") or {}
    matrix = basis.get("species") or {}
    def proton(name):
        sp = matrix.get(name) or {}
        if sp:
            return sp.get("composition") == {"H":1} and sp.get("charge") == 1 and sp.get("phase") == "aqueous"
        return name in ("H+", "H+(aq)", "H+1(aq)", "H+1")
    constraints = record.get("constraints") or []
    cfg = metadata.get("config") or {}
    if not constraints and cfg.get("calculation_type") == "predominance" and cfg.get("diagram"):
        from .simulation_diagram import active_conditions
        constraints = [dict(kind=c["variable"], subject=c.get("species")) for c in active_conditions(cfg["diagram"])]
    if not constraints and cfg.get("equilibrium_constraints"):
        constraints = [c for c in cfg["equilibrium_constraints"]
                       if (record.get("summary") or {}).get("constraint_"+c["id"]+"_target") is not None]
    for row in constraints:
        kind, subject = row["kind"], row.get("subject", row.get("species"))
        if kind == "ph" and (metric == "pH" or metric == "activity" and proton(species)):
            return "ph"
        if kind in ("pe","eh") and metric == "Eh_V":
            return kind
        if kind == "activity" and ((metric == "activity" and subject == species)
                or (metric == "water_activity" and subject and subject == basis.get("water_species"))
                or (metric == "pH" and proton(subject))):
            return kind
        if kind == "fugacity" and metric == "activity" and subject == species:
            return kind
    # A conserved component inventory is a material-balance check, including
    # cases where every permitted carrier of the element is in one phase.
    if element:
        phases = {sp["phase"] for sp in matrix.values() if element in sp["composition"]}
        closed = any(x.get("component") == element and x.get("external_exchange_mol", 0) == 0
                     for x in record.get("balances", []))
        phase = {"dissolved_mol":"aqueous", "solid_mol":"mineral", "solid_delta_mol":"mineral",
                 "gas_mol":"gas"}.get(metric)
        if phase and phase not in phases:
            return "balance"
        if closed and (metric == "total_mol" or phase and phases == {phase}):
            return "balance"
        if (metric == "ppm_solution" and closed and all(s["phase"] == "aqueous" for s in matrix.values())
                and all(x.get("external_exchange_mol",0)==0 for x in record["balances"])):
            return "balance"
    return None


def result_comparison(points, metric, rows, *, by="conditions", species=None, element=None, metadata=None):
    """Use actual coordinates across the entire saved run, including repeated rounds."""
    check(by in ("conditions","position"))
    metadata = metadata or {}
    check(isinstance(metric,str) and
          ((metric in SPECIES and isinstance(species,str) and species.strip() and element is None) or
           (metric in SUMMARY and species is None and element is None) or
           (metric in ELEMENT and species is None and isinstance(element,str) and element in element_list(metadata))), "请选择一个指标，计算 species 指标时须选择对应记录。")
    rows = observations(rows, 3)
    check(rows, "请先输入实测数据。")
    def key(a,b):
        # Group only floating point noise in the actual condition, never
        # interpolate, pick a nearest record or choose between replicates.
        return (round(a,9),round(b,9)) if by == "conditions" else (a,b)
    def coord(q):
        return (q["temperature_c"],q["pressure_bar"]) if by == "conditions" else (q["pass"],q["step"])
    lookup = defaultdict(list)
    for i, q in enumerate(points.summary):
        pair = coord(q)
        if all(finite(v) for v in pair):
            lookup[key(*pair)].append(i)
    comparisons = []
    for a,b,y in rows:
        if by == "position":
            check(a > 0 and b > 0 and a == int(a) and b == int(b), "轮次和位置从 1 开始，必须是整数。")
        else:
            check(a > -273.15 and b > 0, "温度须高于绝对零度，压力须大于零。")
        entry = {"a":a,"b":b,"observed":y}
        comparisons.append(entry)
        hits = lookup.get(key(a,b),[])
        if len(hits) != 1:
            entry.update(error="ambiguous" if hits else "unmatched", candidates=len(hits))
            continue
        i, = hits
        q = points.summary[i]
        entry.update({k:q[k] for k in ("pass","step","temperature_c","pressure_bar","run_index")})
        if (q.get("diagram_status") == "failed" or q.get("status") == "failed"):
            entry.update(error="failed")
            continue
        record = points.record(i)
        reason = control_reason(record, metadata, metric, species, element)
        entry.update(controlled=bool(reason), control_reason=reason)
        if element is not None:
            value = element_point(record, metadata, element).get(metric)
        elif species is not None:
            matches = [x for x in record["species"] if x["species"] == species]
            if len(matches) != 1:
                entry.update(error="missing" if not matches else "ambiguous")
                continue
            value = matches[0].get(metric)
        else:
            value = q.get(metric)
        residual(entry, value)
    return dict(by=by, metric=metric, species=species, element=element,
                unit=(ELEMENT if element else SPECIES if species else SUMMARY)[metric],
                comparisons=comparisons, statistics=statistics(comparisons))


def run_information(points, status, metadata):
    config = metadata.get("config") or {}
    source = metadata.get("database") or status.get("source") or {}
    species = config.get("species", [])
    active = set(species)
    hashes = source.get("calculations")
    versions = source.get("versions") or {}
    completed = len(points.summary)
    def successful(q):
        return q.get("diagram_status") != "failed" and q.get("status") != "failed"
    valid = [q for q in points.summary if successful(q)]
    failed = completed-len(valid)
    def values(field):
        return [q[field] for q in valid if finite(q.get(field))]
    def bounds(field):
        vs = values(field)
        return [min(vs), max(vs)] if vs else None
    balance = values("max_component_balance_error_mol")
    # Molality has meaning only for aqueous solutes. Use phase and solvent
    # information from a committed point, including for legacy settings.
    sample = next((i for i,q in enumerate(points.summary) if successful(q)), None)
    first = points.record(sample)["species"] if sample is not None else []
    solutes = [s["species"] for s in first if s.get("phase_type") == "aqueous" and s.get("molality") is not None]
    return dict(project=project_info(config.get("project")), species=species, solutes=solutes,
                elements=element_list(metadata), cycles=sorted({q["pass"] for q in points.summary}),
                dependencies=sorted(set(hashes)-active) if hashes else None,
                database=source.get("name"), revision=source.get("records_sha256"),
                dirty=bool(source.get("dirty")), versions=versions,
                runtime=metadata.get("runtime_version") or versions.get("reaktoro"),
                activity_model=config.get("activity_model"), gas_model=config.get("gas_model"),
                execution=(metadata.get("execution") or status.get("execution") or {}).get("mode"),
                diagram=config.get("calculation_type")=="predominance",
                total=status["total"], saved=completed, successful=completed-failed,
                failed=failed, remaining=max(0,status["total"]-completed),
                temperature_c=bounds("temperature_c"), pressure_bar=bounds("pressure_bar"),
                max_balance=max(balance) if balance else None, balance_count=len(balance), status=status["status"])
