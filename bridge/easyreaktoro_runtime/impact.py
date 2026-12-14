"""Read-only inventory of simulations which depend on one exact database record."""
from __future__ import annotations

import json
from pathlib import Path
from .analysis import check
from .errors import BridgeError
from .distribution import verify_revision
from .record_checks import links
from .repository import calculation_signature


def usage(handle, name, paths):
    verify_revision(handle)
    check(isinstance(paths, list) and len(paths) <= 1000 and all(isinstance(p, str) and p for p in paths))
    check(isinstance(name, str) and name)
    info = links(handle["records"], name)
    signature = calculation_signature(info["record"])
    children = set(info["used_by"]["direct"] + info["used_by"]["indirect"])
    matches, unreadable = [], []
    skipped = 0
    for text in dict.fromkeys(paths):
        path = Path(text).expanduser()
        try:
            if path.is_symlink():
                raise ValueError()
            result = path.is_dir()
            src = path/"metadata.json" if result else path
            if (src.suffix.lower() != ".json" or src.is_symlink() or not src.is_file()
                    or src.stat().st_size > 25*1024**2):
                raise ValueError()
            doc = json.loads(src.read_text(encoding="utf-8"))
            if not result and doc.get("format") != "easyreaktoro-simulation" and doc.get("version") != 1:
                raise ValueError()
            config = doc["config"]
            db = doc["database"]
            if db.get("kind") != handle["kind"]:
                skipped += 1
                continue
            if handle["kind"] == "rtdb":
                if db.get("id") and handle.get("meta", {}).get("id"):
                    same = db["id"] == handle["meta"]["id"]
                else:
                    same = bool(db.get("path")) and db.get("path") == handle.get("path")
            else:
                same = all(db.get(k) == handle.get(k) for k in ("name","group"))
            if not same:
                skipped += 1
                continue
            hashes = db.get("calculations") or {}
            if (not isinstance(hashes, dict) or not isinstance(config["species"], list)
                    or not all(isinstance(s, str) for s in config["species"])):
                raise ValueError()
            selected = set(config["species"])
            if config.get("calculation_type") == "predominance":
                from .simulation_diagram import active_conditions
                selected.update(c["species"] for c in active_conditions(config["diagram"]) if c["variable"] == "fugacity")
            elif config.get("equilibrium_constraints"):
                from .simulation_constraints import reference_species
                selected.update(reference_species(config))
            affected = sorted(selected & children)
            direct = name in selected
            if not direct and name not in hashes and not affected:
                continue
            comparison = "unknown"
            if name in hashes:
                comparison = "same" if hashes[name] == signature else "changed"
            if (doc.get("execution") or {}).get("mode") == "custom" or (doc.get("code_editor") or {}).get("mode") == "code":
                comparison = "custom"
            project = (config.get("project") or {}).get("name")
            matches.append(dict(path=str(path), name=config.get("name") or path.name, project=project,
                                result=result, direct=direct, via=affected, comparison=comparison))
        except (BridgeError, IndexError, OSError, TypeError, ValueError, KeyError, AttributeError, RecursionError):
            unreadable.append(str(path))
    verify_revision(handle)
    return dict(matches=matches, skipped=skipped, unreadable=unreadable, used_by=info["used_by"],
                dirty=bool(handle.get("dirty")))
