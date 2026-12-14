"""RTDB integrity and native model assembly, shared by the reader and GUI."""
from __future__ import annotations

import json
import math
from typing import Any

from . import models, repository
from .errors import require


def _dependency_options(record: dict, candidates: list[dict]) -> list[dict]:
    source = record.get("provenance", {})
    same = [x for x in candidates if all(x.get("provenance", {}).get(k) == source.get(k) for k in ("provider", "group", "database"))]
    options = same or candidates
    # A name alone cannot identify conflicting thermodynamic records. Equal
    # definitions are interchangeable here; otherwise require disambiguation.
    groups = {}
    for item in options:
        signature = repository.fingerprint({k: item.get(k) for k in ("formula", "composition", "charge", "state", "model", "reaction", "dependencies", "activity_parameters")})
        groups.setdefault(signature, []).append(item)
    return [sorted(group, key=lambda x: (x["name"], x["fingerprint"]))[0] for group in groups.values()]


def _closure(index: dict[str, list[dict[str, Any]]], seeds: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[list[str]]]:
    selected = {}; missing = []; cycles = []; visited = set(); active = {}; path = []
    # Iterative DFS: imported deep chains must not exhaust Python's call stack.
    events = [("visit", seed, None) for seed in reversed(seeds)]
    while events:
        action, record, dependency = events.pop()
        identity = record["fingerprint"]
        if action == "leave":
            active.pop(identity, None); path.pop(); visited.add(identity); continue
        if action == "dependency":
            chain = [x["name"] for x in path] + [dependency]
            if dependency == record["name"]:
                cycles.append([record["name"], dependency]); continue
            options = _dependency_options(record, index.get(dependency, []))
            if len(options) != 1:
                missing.append({"code": "AMBIGUOUS_DEPENDENCY" if options else "MISSING_DEPENDENCY", "species": record["name"], "dependency": dependency, "chain": chain, "candidates": [x["name"] + " / " + str(x.get("provenance", {}).get("database", "")) for x in options]})
            else: events.append(("visit", options[0], None))
            continue
        if identity in active:
            cycles.append([x["name"] for x in path[active[identity]:]] + [record["name"]]); continue
        if identity in visited: continue
        selected[identity] = record; active[identity] = len(path); path.append(record)
        events.append(("leave", record, None))
        events.extend(("dependency", record, dep) for dep in reversed(record.get("dependencies", [])))
    return list(selected.values()), missing, cycles


def _order_native_records(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Place formation reactants before products for Reaktoro's YAML reader."""
    pending = {x["name"]: x for x in records}; ordered = []; seen = set()
    require(len(pending) == len(records), "DUPLICATE_NAME", "error.duplicateName", "原生记录名称重复")
    while pending:
        ready = [x for x in pending.values() if set(x.get("dependencies", [])).issubset(seen)]
        require(bool(ready), "NATIVE_DEPENDENCY_ORDER", "error.nativeDependencyOrder", "原生 YAML 存在缺失、循环或非原生依赖，无法独立重新加载")
        for item in ready:
            ordered.append(item); seen.add(item["name"]); pending.pop(item["name"])
    return ordered


def _yaml_species(record: dict[str, Any], interpolation: dict[str, Any] | None = None) -> list[str]:
    composition = " ".join(f"{float(value):g}:{symbol}" for symbol, value in sorted(record.get("composition", {}).items()))
    quote = lambda value: json.dumps(str(value), ensure_ascii=False)
    lines = [f"- Name: {quote(record['name'])}", f"  Formula: {quote(record.get('formula') or record['name'])}", f"  Elements: {quote(composition)}", f"  Charge: {float(record.get('charge', 0))}", f"  AggregateState: {quote(record.get('state', 'Unknown'))}"]
    if interpolation:
        lines += ["  StandardThermoModel:", "    Interpolation:"]
        for key, value in interpolation.items(): lines.append(f"      {key}: {json.dumps(value, separators=(',', ':'))}")
        return lines
    reaction = record.get("reaction") or {}; reaction_yaml = reaction.get("model_parameters_yaml", "")
    if reaction.get("reactants") and reaction_yaml:
        reactants = " ".join(f"{float(value):g}:{name}" for name, value in reaction["reactants"].items())
        lines += ["  FormationReaction:", f"    Reactants: {quote(reactants)}", "    ReactionStandardThermoModel:"] + ["      " + line for line in reaction_yaml.splitlines()]
    else:
        raw = str(record.get("model", {}).get("parameters_yaml", "")).strip()
        require(bool(raw), "NATIVE_MODEL_MISSING", "error.nativeModelMissing", f"{record['name']} 没有可导出的原生模型参数")
        lines += ["  StandardThermoModel:"] + ["    " + line for line in raw.splitlines()]
    return lines


def _external_term(term):
    """Use the same external reference snapshot and coefficient as the converted MRB evaluator."""
    import hashlib
    import yaml
    raw = term["native_yaml"]
    if term.get("snapshot_sha256") and hashlib.sha256(raw.encode()).hexdigest() != term["snapshot_sha256"]:
        raise ValueError("Incorrect reference digest")
    item, = (x for x in yaml.safe_load(raw)["Species"] if x["Name"] == term["name"])
    composition = {}
    for pair in item["Elements"].split():
        amount, symbol = pair.split(":")
        composition[symbol] = composition.get(symbol, 0) + float(amount)
    z, coefficient = float(item["Charge"]), float(term["coefficient"])
    if not composition or not coefficient or not all(math.isfinite(x) for x in (*composition.values(), z, coefficient)):
        raise ValueError("Invalid external composition")
    return {"charge": z, "composition": composition}, coefficient


def record_issues(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    issues = []
    index: dict[str, list[dict]] = {}
    for record in records: index.setdefault(record["name"], []).append(record)
    for name, items in index.items():
        if len(items) > 1: issues.append({"code": "DUPLICATE_NAME", "severity": "error", "species": name, "message": f"物种名称重复：{name}"})
    for record in records:
        name = record["name"]
        def issue(code: str, message: str) -> None:
            issues.append({"code": code, "severity": "warning" if record.get("disabled") else "error", "species": name, "message": f"{name}：{message}"})
        if record.get("disabled"): issue("DISABLED_DRAFT", "草稿不参与计算或正式导出")
        for x in models.validate_model(record.get("model", {}), record.get("disabled", False)): issue(x["code"], x["message"])
        composition = record.get("composition", {})
        if not composition or any(not isinstance(v, (float, int)) or not math.isfinite(v) or v <= 0 for v in composition.values()): issue("COMPOSITION_INVALID", "元素组成必须包含大于 0 的有限数值")
        definition = models.REGISTRY.get(record.get("model", {}).get("type"))
        if definition and definition.states and record.get("state") not in definition.states: issue("MODEL_STATE_MISMATCH", "相态不适用于该模型")
        if record.get("model", {}).get("type") == "akinfiev-diamond" and record.get("charge") != 0: issue("MODEL_CHARGE_MISMATCH", "Akinfiev–Diamond 仅适用于中性水溶物种")
        for key, value in record.get("valid_tp", {}).items():
            if not isinstance(value, list) or len(value) != 2 or any(not isinstance(x, (int, float)) or not math.isfinite(x) or x <= 0 for x in value) or value[0] >= value[1]: issue("INVALID_TP_RANGE", f"{key} 必须是正数且下限小于上限")
        activity = record.get("activity_parameters", {})
        if "ion_size_angstrom" in activity:
            size = activity["ion_size_angstrom"]
            if not isinstance(size, (int, float)) or not math.isfinite(size) or size <= 0: issue("ACTIVITY_PARAMETER_INVALID", "离子尺寸 aᵢ 必须大于 0 Å")
        reactants = record.get("reaction", {}).get("reactants", {})
        model = record.get("model", {})
        converted = model.get("type") == "converted-standard-state" and model.get("kind") == "mrb"
        if (definition and definition.reaction_based) or converted:
            auxiliary = model.get("auxiliary_reactants", []) if converted else []
            extra = []
            try:
                extra = [_external_term(term) for term in auxiliary]
            except ImportError:
                issues.append({"code": "EXTERNAL_CHECK_UNAVAILABLE", "severity": "warning", "species": name,
                               "message": "检查外部参考记录需要 PyYAML"})
            except Exception:
                issue("EXTERNAL_REFERENCE_INVALID", "无法核对外部参考记录的组成或校验值")
            if not reactants and not auxiliary: issue("REACTION_REQUIRED", "需要填写形成反应")
            refs = model.get("reference_evaluators", {}) if converted else {}
            if isinstance(refs, dict) and not set(refs).issubset(reactants):
                issue("REFERENCE_CONVENTION", "参考态约定引用了反应中不存在的物种")
            if set(reactants) != set(record.get("dependencies", [])): issue("REACTION_DEPENDENCIES", "形成反应与引用物种不一致")
            if any(not isinstance(v, (int, float)) or not math.isfinite(v) or v == 0 for v in reactants.values()): issue("REACTION_COEFFICIENT", "反应系数必须是非零有限数值")
            elif (reactants or extra) and (not auxiliary or extra) and all(len(index.get(x, [])) == 1 for x in reactants):
                balance: dict[str, float] = {}; charge = 0.0
                terms = [(index[dep][0], coefficient) for dep, coefficient in reactants.items()]
                for source, coefficient in terms + extra:
                    charge += coefficient * source.get("charge", 0)
                    for symbol, amount in source.get("composition", {}).items(): balance[symbol] = balance.get(symbol, 0) + coefficient * amount
                if any(abs(balance.get(e, 0)-composition.get(e, 0)) > 1e-7 for e in set(balance) | set(composition)) or abs(charge-record.get("charge", 0)) > 1e-7: issue("REACTION_UNBALANCED", "形成反应的元素或电荷不守恒，请检查已有物种与计量系数")
        for dependency in record.get("dependencies", []):
            if dependency not in index: issue("MISSING_DEPENDENCY", f"缺少已有物种 {dependency}")
            elif index[dependency][0].get("disabled") and not record.get("disabled"): issue("DISABLED_DEPENDENCY", f"引用的物种 {dependency} 是草稿")
    _, _, cycles = _closure(index, [x for x in records if not x.get("disabled")])
    for cycle in cycles: issues.append({"code": "DEPENDENCY_CYCLE", "severity": "error", "species": cycle[0], "message": "反应循环：" + " → ".join(cycle)})
    return issues


def links(records, name):
    """Keep ambiguous names visible. Never select the first match for a dependency."""
    from collections import defaultdict
    from copy import deepcopy
    parents, children = defaultdict(set), defaultdict(set)
    found = []
    for row in records:
        if row["name"] == name:
            found.append(row)
        for dep in row.get("dependencies", []):
            parents[row["name"]].add(dep)
            children[dep].add(row["name"])
    require(len(found) == 1, "SPECIES_NOT_UNIQUE", "error.speciesNotFound", name)

    def walk(edges):
        seen, pending = {name}, [name]
        while pending:
            for other in edges[pending.pop()]:
                if other not in seen:
                    seen.add(other)
                    pending.append(other)
        return {"direct": sorted(edges[name]), "indirect": sorted(seen - edges[name] - {name})}

    return {"record": deepcopy(found[0]), "requires": walk(parents), "used_by": walk(children)}
