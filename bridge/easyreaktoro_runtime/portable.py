"""Create a new self-contained calculation database from an explicit selection."""
from __future__ import annotations

import copy
import os
from pathlib import Path
import re
import tempfile
import uuid

from . import repository
from .errors import require, BridgeError
from .record_checks import _closure
from .loader import load_database
from .distribution import verify_revision
from .references import display_references

_LOCAL = re.compile(r"file://|(?:^|\s)~/|/(?:Users|home|tmp|private|Volumes|var/folders|Applications|opt|mnt|media)/|\b[A-Za-z]:[\\/]|\\\\[^\\]+\\", re.I)
_PRIVATE = re.compile(r"unpublished|confidential|private data|未发表|未公开|保密", re.I)


def _flag(value, pattern):
    if isinstance(value, dict):
        return any(pattern.search(k) or _flag(v, pattern) for k, v in value.items())
    if isinstance(value, list):
        return any(_flag(x, pattern) for x in value)
    return isinstance(value, str) and bool(pattern.search(value))


def share(handle, *, names=None, path=None, token=None, include_calibration=False):
    """Preview or commit. Export consumes only the data reviewed in the preview."""
    require(handle["kind"]=="rtdb", "RTDB_ONLY", "error.simulationInput", "Open a personal RTDB first.")
    verify_revision(handle)
    rows = handle["records"]
    require(isinstance(include_calibration, bool), "INVALID_OPTION", "error.simulationInput",
            "include_calibration must be a boolean.")
    active = [r for r in rows if not r.get("disabled")]
    require(names is None or (isinstance(names, list) and names and all(isinstance(n, str) for n in names)),
            "EMPTY_SELECTION", "error.simulationInput", "Select one or more species.")
    index = {}
    for r in active:
        index.setdefault(r["name"], []).append(r)
    selection = sorted(index if names is None else set(names))
    invalid = [n for n in selection if len(index.get(n, [])) != 1]
    require(selection and not invalid, "INVALID_SELECTION","error.simulationInput",
            "Missing, disabled or ambiguous species: " + ", ".join(invalid))
    seeds = [index[n][0] for n in selection]
    subset, missing, cycles = _closure(index, seeds)
    require(not missing and not cycles, "SIMULATION_DEPENDENCY","error.simulationInput", str(missing or cycles))
    exported = []
    flags = {"local_paths":[], "sensitive":[], "no_reference":[], "calibrations":[]}
    for original in subset:
        r = copy.deepcopy(original)
        r["notes"] = ""
        r["tags"] = []
        if "calibration" in r["model"]:
            flags["calibrations"].append(r["name"])
            if not include_calibration:
                del r["model"]["calibration"]
        r["provenance"] = {k:v for k,v in r.get("provenance",{}).items() if k in (
            "source", "display_source", "provider", "group", "database", "runtime_version", "local_thermo",
            "source_fingerprint", "source_species", "water_count", "water_species", "representation_family",
            "representation_kind", "local_equilibrium", "aliases")}
        if _flag(r, _LOCAL):
            flags["local_paths"].append(r["name"])
        if _flag(original, _PRIVATE) or not original.get("provenance",{}).get("source"):
            flags["sensitive"].append(r["name"])
        if not display_references(r["references"]):
            flags["no_reference"].append(r["name"])
        exported.append(repository.normalize_species(r))
    required = sorted({r["name"] for r in exported} - set(selection))
    meta = {k:v for k,v in handle["meta"].items() if k in (
        "required_reaktoro_version","minimum_reader_version","runtime_version")}
    review = repository.fingerprint([selection, exported, meta, flags, include_calibration])
    info = {"selection_count":len(selection), "dependencies":required, "export_count":len(exported),
            "exclude_count":len(rows)-len(exported), "token":review, **flags}
    if path is None:
        return info
    require(token == review,"STALE_EXPORT","error.simulationInput","The selection changed. Preview the export again.")
    require(not flags["local_paths"],"PRIVATE_PATH","error.simulationInput","Remove local paths from shared fields first.")
    target = Path(path).expanduser()
    require(target.suffix.lower()==".rtdb" and not target.is_symlink(),
            "RTDB_EXTENSION","error.rtdbExtension",str(target))
    target = target.resolve()
    meta.update(id=uuid.uuid4().hex, name=target.stem, created_at=repository.now())
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        staged = Path(tmp)/"portable.rtdb"
        repository.save(str(staged),meta,exported,action="portable",exclusive=True)
        loaded = load_database(staged)
        require(len(loaded.species())==len(exported),"RTDB_INVALID","error.rtdbInvalid","Species count mismatch.")
        try:
            os.link(staged,target)
        except FileExistsError as e:
            raise BridgeError("RTDB_ALREADY_EXISTS","error.rtdbAlreadyExists","Choose a new filename.") from e
    return {**info, "output_path":str(target)}
