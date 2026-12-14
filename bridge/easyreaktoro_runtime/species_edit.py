"""Expose equation inputs, never structural fields or reference conventions."""
from __future__ import annotations

import math

from . import converted
from .errors import require

_NATIVE = {
    "HKF": {"Gf":"J/mol", "Hf":"J/mol", "Sr":"J/mol/K", "a1":"J/(mol·Pa)", "a2":"J/mol",
            "a3":"J·K/(mol·Pa)", "a4":"J·K/mol", "c1":"J/mol/K", "c2":"J·K/mol", "wref":"J/mol", "Tmax":"K"},
    "HollandPowell": {"Gf":"J/mol", "Hf":"J/mol", "Sr":"J/mol/K", "Vr":"m³/mol", "Tmax":"K",
                      "a":"J/mol/K", "b":"J/mol/K²", "c":"J·K/mol", "d":"J/(mol·K½)",
                      "alpha0":"K⁻¹", "kappa0":"Pa", "kappa0p":"1", "kappa0pp":"Pa⁻¹"},
    "WaterHKF": {"Ttr":"K", "Str":"J/mol/K", "Gtr":"J/mol", "Htr":"J/mol"},
    "MaierKelley": {"Gf":"J/mol", "Hf":"J/mol", "Sr":"J/mol/K", "Vr":"m³/mol", "Tmax":"K",
                    "a":"J/mol/K", "b":"J/mol/K²", "c":"J·K/mol"},
    "Constant": {"G0":"J/mol", "H0":"J/mol", "V0":"m³/mol", "Cp0":"J/mol/K"},
    "VantHoff": {"lgKr":"1", "dHr":"J/mol", "Tr":"K", "Pr":"Pa"},
    "PhreeqcLgK": {"A1":"1", "A2":"K⁻¹", "A3":"K", "A4":"1", "A5":"K²", "A6":"K⁻²", "Pr":"Pa"},
}


def native_data(record):
    reaction = record.get("reaction") or {}
    if reaction.get("reactants") and reaction.get("model_parameters_yaml"):
        return reaction, "model_parameters_yaml"
    return record.get("model", {}), "parameters_yaml"


def _numeric(value):
    return type(value) in (float, int) and math.isfinite(value)


def _fields(record):
    model = record["model"]
    if model.get("type") == converted.MODEL_TYPE:
        if converted.validate(model):
            return
        params = model["parameters"]
        visible = converted.visible_parameters(model)
        for field in converted.parameter_definition(model)["parameters"]:
            name = field["name"]
            key, _, index = name.partition(" / ")
            if key not in visible or key in ("nCp", "nEqu", "reference_offsets"):
                continue
            if index:
                i = int(index) - 1
                if i >= len(visible[key]):
                    continue
                if key == "Param" and i == 2 and (model.get("is_gas") or model["kind"] == "akinfiev-diamond"):
                    continue
                if key in ("T","dH","dV","dVdT") and (i >= params["nEqu"]-1 or (key == "dV" and model.get("is_gas"))):
                    continue
                yield field, params[key], i
            else:
                yield field, params, key
    elif model.get("type") == "reaktoro-native":
        container, key = native_data(record)
        try:
            import yaml
            data = yaml.safe_load(container.get(key) or "")
        except Exception:
            return
        if not isinstance(data, dict) or len(data) != 1:
            return
        kind, params = next(iter(data.items()))
        if not isinstance(params, dict):
            return
        for param, unit in _NATIVE.get(kind, {}).items():
            if _numeric(params.get(param)) and not (param == "Tmax" and params[param] == 0):
                yield {"name": f"{kind} / {param}", "label": param, "unit": unit}, params, param


def editable_parameters(record):
    return [dict(field, value=source[key]) for field, source, key in _fields(record)]


def apply_edits(record, edits):
    fields = {f["name"]: (source, key) for f, source, key in _fields(record)}
    require(isinstance(edits, dict) and edits.keys() <= fields.keys(),
            "MODEL_INVALID", "error.modelInvalid", "该字段不属于当前模型的可编辑参数。")
    changed = False
    for name, value in edits.items():
        params, key = fields[name]
        require(_numeric(value) and (key not in ("Tr", "Pr", "Tmax", "Ttr", "kappa0") or value > 0),
                "MODEL_INVALID", "error.modelInvalid", f"{name}: Invalid parameter value")
        if params[key] != value:
            params[key] = float(value)
            changed = True
    if changed and record["model"]["type"] == "reaktoro-native":
        import yaml
        container, raw_key = native_data(record)
        kind = next(iter(edits)).split(" / ")[0]
        # All editable native fields belong to one mapping in the loaded YAML.
        data = {kind: fields[next(iter(edits))][0]}
        container[raw_key] = yaml.safe_dump(data, sort_keys=False).strip()
        model = record["model"]
        if container is not model and model.get("parameters_yaml"):
            # Some Reaktoro exports repeat a reaction model in a list with a null slot.
            mirror = yaml.safe_load(model["parameters_yaml"])
            for item in mirror if isinstance(mirror, list) else [mirror]:
                if isinstance(item, dict) and kind in item:
                    item[kind] = data[kind]
            model["parameters_yaml"] = yaml.safe_dump(mirror, sort_keys=False).strip()
        if isinstance(model.get("parameters"), dict) and kind in model["parameters"]:
            model["parameters"][kind].update(data[kind])
        # The original database fingerprint still describes the source, not the edited copy.
        record["provenance"]["local_thermo"] = True
    return changed
