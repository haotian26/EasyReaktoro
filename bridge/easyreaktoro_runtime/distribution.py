"""Portable scientific identities shared by saved settings, runs and the API."""
from __future__ import annotations

import sys

from . import __version__, repository


DESKTOP_VERSION = None


def versions():
    from .service import VERSION
    return {"engine": __version__, "python": sys.version.split()[0], "reaktoro": VERSION,
            "interface": "desktop" if DESKTOP_VERSION else "python",
            **({"easyreaktoro": DESKTOP_VERSION} if DESKTOP_VERSION else {})}


def verify_revision(handle):
    from .errors import require
    if handle.get("kind") == "rtdb" and handle.get("revision"):
        require(handle["revision"] == repository.revision(handle["path"]),
                "RTDB_REOPEN", "error.simulationInput", "Database changed or moved. Reopen before continuing.")


def selection(records, config):
    from .simulation import required_records
    from .simulation_constraints import reference_species
    names = config["species"]
    controls = reference_species(config) if config.get("equilibrium_constraints") and config.get("calculation_type") != "predominance" else []
    if config.get("calculation_type") == "predominance":
        from .simulation_diagram import active_conditions
        controls = [row["species"] for row in active_conditions(config["diagram"])
                    if row.get("variable") == "fugacity"]
    selected = list(dict.fromkeys([*names, *controls]))
    subset = required_records(records, selected)
    return {r['name']: repository.calculation_signature(r) for r in subset}


def bind(source, records, config):
    """Drafts can be incomplete. Never guess a missing or ambiguous definition."""
    from .errors import BridgeError
    result = {**source, "versions": versions()}
    try:
        if config.get("species"):
            result["calculations"] = selection(records, config)
    except (BridgeError, KeyError, TypeError, ValueError, IndexError):
        pass
    return result


def differences(saved, actual):
    """Ignore reference-only edits if both snapshots have scientific hashes."""
    if not saved:
        return {"unverified": True}
    mismatch = {}
    if saved.get("kind") != actual.get("kind"):
        mismatch["source"] = True
    elif saved.get("kind") == "official":
        if any(saved.get(k) != actual.get(k) for k in ("group", "name")):
            mismatch["source"] = True
    elif saved.get("id") and saved["id"] != actual.get("id"):
        mismatch["source"] = True
    old, new = saved.get("calculations"), actual.get("calculations")
    if old and not new:
        mismatch["unverified"] = True
    elif old and new:
        changed = sorted(k for k in set(old) | set(new) if old.get(k) != new.get(k))
        if changed:
            mismatch["changed"] = changed
    elif saved.get("records_sha256"):
        if saved["records_sha256"] != actual.get("records_sha256"):
            mismatch["records"] = True
    else:
        mismatch["unverified"] = True
    return mismatch
