"""Read-only comparisons and reviewed, in-memory RTDB changes.

The file is written only by the ordinary versioned save. The UI never submits
replacement records. A review is tied to the open handle, content and inputs.
"""
from __future__ import annotations

from collections import defaultdict
from copy import deepcopy
import json
from pathlib import Path
import re
import uuid

from . import repository as repo
from .database_versions import VersionStore
from .distribution import verify_revision
from .errors import require
from .references import display_references
from .record_checks import record_issues

STALE = "数据或选择已变化，请重新预览。"
CHOICE = "请选择有效的记录和操作。"
SKIP = {"id", "fingerprint", "read_only"}
ABSENT = object()


def check(ok, message=CHOICE):
    require(ok, "REVIEW_REQUIRED", "error.reviewRequired", message)


def _units(record):
    from . import models, converted
    model = (record or {}).get("model", {})
    if model.get("type") == converted.MODEL_TYPE:
        return {x["name"]: x["unit"] for x in converted.parameter_definition(model)["parameters"]}
    definition = models.REGISTRY.get(model.get("type"))
    return {x.name: x.unit for x in definition.parameters} if definition else {}


def changed_fields(old, new):
    """Preserve exact numbers for the audit. Do not equate false with zero."""
    result = []

    def walk(a, b, path):
        if isinstance(a, dict) and isinstance(b, dict):
            for k in sorted(a.keys() | b.keys()):
                if path or k not in SKIP:
                    walk(a.get(k, ABSENT), b.get(k, ABSENT), [*path, k])
        elif isinstance(a, list) and isinstance(b, list):
            for i in range(max(len(a), len(b))):
                walk(a[i] if i < len(a) else ABSENT, b[i] if i < len(b) else ABSENT, [*path, i])
        elif a != b or isinstance(a, bool) != isinstance(b, bool):
            result.append({"field": path, **({"before": a} if a is not ABSENT else {}),
                           **({"after": b} if b is not ABSENT else {})})
    walk(old or {}, new or {}, [])
    if any(x["field"][:2] == ["model", "parameters"] for x in result):
        left, right = _units(old), _units(new)
        for x in result:
            path = x["field"]
            if len(path) == 3 and path[:2] == ["model", "parameters"]:
                units = [u.get(path[2]) for side, u in (("before", left), ("after", right)) if side in x]
                if units and units[0] and len(set(units)) == 1:
                    x["unit"] = units[0]
    return result


def audit_changes(before, after):
    older = {x["id"]: x for x in before}
    newer = {x["id"]: x for x in after}
    events = []
    for i in sorted(older.keys() | newer.keys()):
        a, b = older.get(i), newer.get(i)
        if a is b or (a and b and a == b):
            continue
        item = {"id": i, "name": (b or a)["name"]}
        if not a or not b:
            # Avoid duplicating the entire imported dataset in the audit log.
            item["event"] = "added" if b else "removed"
            item["record_hash"] = (b or a)["fingerprint"]
        else:
            fields = changed_fields(a, b)
            if not fields:
                continue
            item.update(event="updated", fields=fields)
        events.append(item)
    return events


def timeline(handle, sid):
    history = []
    entries = handle.get("histories", {}).get("audit", [])
    for action, raw, stamp in entries:
        if not isinstance(raw, str):
            continue
        try:
            row = json.loads(raw)
        except ValueError:
            continue
        if isinstance(row, dict):
            history.append((row, action, stamp))
    history.extend((r, r["action"], None) for r in handle.get("pending_audit", []))
    output = []
    for data, action, when in reversed(history):
        changes = data.get("record_changes")
        change = next((c for c in changes if isinstance(c, dict) and c.get("id") == sid), None) if isinstance(changes, list) else None
        if not change:
            if data.get("species_id") != sid and not any(
                isinstance(data.get(k), list) and sid in data[k] for k in ("added_ids", "updated_ids")):
                continue
            change = {}
        output.append({"action": action, "when": when, "event": change.get("event"),
                       "fields": change.get("fields", []), "name": change.get("name"),
                       "source_revision": data.get("source_revision")})
    return output


def _doi(value):
    return re.sub(r"^(?:https?://(?:dx\.)?doi\.org/|doi:\s*)", "", str(value or "").strip(), flags=re.I).strip()


def citation(raw):
    entries = display_references([raw])
    if not entries:
        return None
    ref = entries[0]
    text = str(ref.get("raw") or ref.get("citation") or ref.get("text") or ". ".join(
        str(ref[k]) for k in ("authors", "year", "title", "journal", "volume", "pages") if ref.get(k))).strip()
    doi = _doi(ref.get("doi"))
    # Keep different supplied citations (including table/page locators) distinct.
    return {"text": text, "doi": doi, "id": repo.fingerprint([text, doi.casefold()])}


def bibliography(records):
    grouped, variants = {}, defaultdict(set)
    for row in records:
        seen = set()
        for ref in row.get("references", []):
            item = citation(ref)
            if not item or item["id"] in seen:
                continue
            key = item["id"]
            seen.add(key)
            group = grouped.setdefault(key, {**item, "species": []})
            group["species"].append({"id": row["id"], "name": row["name"]})
            if item["doi"]:
                variants[item["doi"].casefold()].add(key)
    for row in grouped.values():
        row["variants"] = len(variants.get(row["doi"].casefold(), []))
    return sorted(grouped.values(), key=lambda row: (-len(row["species"]), row["text"].casefold()))


def selected(ids, rows):
    check(isinstance(ids, list) and ids and all(isinstance(i, str) for i in ids))
    check(len(ids) == len(set(ids)) and set(ids).issubset(rows), STALE)
    return [rows[i] for i in ids]


def _reference(request):
    text, doi = request.get("text", ""), request.get("doi", "")
    check(isinstance(text, str) and isinstance(doi, str) and len(doi) <= 2048)
    text, doi = text.strip(), _doi(doi)
    check(0 < len(text) <= 32000 or (not text and doi))
    check(not doi or bool(re.fullmatch(r"10\.\d{4,9}/\S+", doi, re.I)), "请检查 DOI 格式。")
    ref = {"kind": "literature", "raw": text, **({"doi": doi} if doi else {})}
    check(citation(ref))
    return ref


def _edit_references(row, operation, request):
    references = row.get("references", [])
    prior = request.get("reference")
    change = None if operation == "unlink" else _reference(request)
    new_id = citation(change)["id"] if change else None
    output, found = [], False
    keys = [(citation(ref) or {}).get("id") for ref in references]
    if operation == "cite":
        if new_id not in keys:
            row["references"] = [*references, change]
        return
    check(isinstance(prior, str) and prior)
    for key, ref in zip(keys, references):
        if key != prior or (key == new_id and operation != "unlink"):
            output.append(ref)
            found |= key == prior
            continue
        found = True
        if change:
            # Preserve each occurrence's role and locators. A DOI-only edit
            # must not flatten a structured reference into rendered text.
            item = dict(ref) if isinstance(ref, dict) else {"raw": ref}
            if citation(ref)["text"] != change["raw"]:
                for field in ("citation", "text", "authors", "year", "title", "journal", "volume", "pages"):
                    item.pop(field, None)
                item["raw"] = change["raw"]
            item.pop("doi", None)
            if change.get("doi"):
                item["doi"] = change["doi"]
            if item not in output and item not in references:
                output.append(item)
    check(found, STALE)
    row["references"] = output


def bulk(before, request):
    rows = {row["id"]: row for row in before}
    items = selected(request.get("ids"), rows)
    op = request.get("operation")
    check(op in ("cite", "correct", "unlink", "source", "tag", "untag"))
    for old in items:
        row = deepcopy(old)
        if op in ("cite", "correct", "unlink"):
            _edit_references(row, op, request)
        else:
            value = request.get("value")
            check(isinstance(value, str) and value.strip() and len(value) <= 2000)
            value = value.strip()
            if op == "source":
                origin = row["provenance"]
                key = "display_source" if "display_source" in origin or not isinstance(origin.get("source", ""), str) else "source"
                origin[key] = value
            elif op == "tag":
                if value not in row["tags"]:
                    row["tags"].append(value)
            else:
                row["tags"] = [x for x in row["tags"] if x != value]
        rows[row["id"]] = repo.normalize_species(row)
    return list(rows.values()), {"action": "species.bulk." + op}


def _read(path, expected=None):
    path = Path(path).expanduser().resolve()
    check(path.suffix.lower() == ".rtdb" and path.is_file(), "请选择 .rtdb 数据库文件。")
    digest = repo.revision(path)
    check(not expected or expected == digest, STALE)
    def isolated():
        return not any(Path(str(path) + ext).exists() for ext in ("-wal", "-journal"))
    check(isolated(), "数据库正在被其他 SQLite 程序使用。请关闭其他程序后重试，或另存为新文件。")
    meta, items = repo.open_database(str(path))
    check(repo.revision(path) == digest and isolated(), STALE)
    return meta, items, digest


def _same_calculation(a, b):
    # A validity range can affect the solver even if model coefficients match.
    if all(a.get(k) == b.get(k) for k in ("name", "valid_tp", "composition", "charge", "state",
                                         "formula", "model", "reaction", "dependencies", "activity_parameters",
                                         "disabled", "provenance")):
        return True
    return (a["valid_tp"] == b["valid_tp"] and
            repo.calculation_signature(a) == repo.calculation_signature(b) and
            (a["model"].get("runtime_version") or a["provenance"].get("runtime_version")) ==
            (b["model"].get("runtime_version") or b["provenance"].get("runtime_version")))


def _indexed(records):
    index = {x["name"]: x for x in records}
    check(len(index) == len(records), "RTDB 中有重复物种名称")
    return index


def compare_records(current, incoming):
    left, right = _indexed(current), _indexed(incoming)
    ids = {x["id"]: x for x in current}
    out = []
    for name in sorted(left.keys() | right.keys(), key=str.casefold):
        a, b = left.get(name), right.get(name)
        row = b or a
        entry = {"name": name, "formula": row["formula"], "state": row["state"]}
        if not b:
            kind = "local"
        elif b["id"] in ids and ids[b["id"]]["name"] != name:
            kind = "renamed"
            entry["other"] = ids[b["id"]]["name"]
        elif not a:
            kind = "new"
        elif any(a.get(k) != b.get(k) for k in ("state", "composition", "charge", "formula")):
            kind = "identity"
        elif not _same_calculation(a, b):
            kind = "conflict"
        elif any(a.get(k) != b.get(k) for k in set(a) | set(b) if k not in SKIP):
            kind = "metadata"
        else:
            kind = "equal"
        entry["kind"] = kind
        out.append(entry)
    return out


def compare_file(handle, request):
    source = Path(request.get("path") or "").expanduser().resolve()
    check(source != Path(handle["path"]).resolve(), "请选择另一个数据库。")
    meta, rows, digest = _read(source, request.get("revision"))
    # Retain a source-wide runtime requirement on records copied into an
    # unpinned database, including on repeat comparison with that database.
    required = meta.get("required_reaktoro_version")
    if required and not handle["meta"].get("required_reaktoro_version"):
        for row in rows:
            pin = row["model"].get("runtime_version") or row["provenance"].get("runtime_version")
            if not pin:
                row["provenance"]["runtime_version"] = required
    return meta, rows, digest


def merge(handle, request):
    meta, source, digest = compare_file(handle, request)
    check(request.get("revision") == digest, STALE)
    incoming, current = _indexed(source), _indexed(handle["records"])
    kinds = {x["name"]: x["kind"] for x in compare_records(handle["records"], source)}
    names = request.get("names")
    check(isinstance(names, list) and names and all(isinstance(n, str) and
          kinds.get(n) in ("new", "metadata", "conflict") for n in names))
    check(len(set(names)) == len(names))
    # Never replace a differing parent because its product was selected.
    explicit, pending, seen = set(names), list(names), set()
    missing, blocked, automatic = set(), set(), set()
    while pending:
        name = pending.pop()
        if name in seen:
            continue
        seen.add(name)
        if name not in incoming:
            missing.add(name)
            continue
        if kinds[name] in ("identity", "renamed") or (kinds[name] == "conflict" and name not in explicit):
            blocked.add(name)
            continue
        if kinds[name] == "new" and name not in explicit:
            automatic.add(name)
        pending.extend(incoming[name].get("dependencies", []))
    if blocked or missing:
        return None, {"blocked": sorted(blocked), "missing": sorted(missing)}
    required = meta.get("required_reaktoro_version")
    if required and any(kinds[n] in ("new", "conflict") for n in seen):
        existing = handle["meta"].get("required_reaktoro_version")
        check(not existing or existing == required, "两个数据库要求的 Reaktoro 版本不同。")
    for name in sorted(explicit | automatic):
        row = incoming[name]
        before = current.get(name)
        if kinds[name] == "metadata":
            row = repo.merge_supplemental(before, row)
        else:
            row = deepcopy(row)
            if required and not handle["meta"].get("required_reaktoro_version"):
                pin = row["model"].get("runtime_version") or row["provenance"].get("runtime_version")
                check(not pin or pin == required, "两个数据库要求的 Reaktoro 版本不同。")
        # A replacement preserves the target ID, so groups and history follow it.
        current[name] = repo.normalize_species({**row, "id": (before or row)["id"]})
    return list(current.values()), {"action": "database.merge", "source_revision": digest,
                                    "automatic": sorted(automatic)}


def rewrite_links(records, old_name, new_name):
    updated = []
    for row in records:
        source = row.get("provenance", {})
        reactants = row.get("reaction", {}).get("reactants") or {}
        refs = row.get("model", {}).get("reference_evaluators") or {}
        if not (old_name in row["dependencies"] or old_name in reactants or old_name in refs or
                old_name in (source.get("source_species"), source.get("water_species"))):
            continue
        for key in ("source_species", "water_species"):
            if source.get(key) == old_name:
                source[key] = new_name
        check(new_name not in row["dependencies"], "恢复的名称已被其他记录使用。")
        row["dependencies"] = sorted(new_name if n == old_name else n for n in row["dependencies"])
        for mapping in (reactants, refs):
            if old_name in mapping:
                check(new_name not in mapping, "恢复的名称已被其他记录使用。")
                mapping[new_name] = mapping.pop(old_name)
        row["fingerprint"] = repo.normalize_species(row)["fingerprint"]
        updated.append(row["id"])
    return updated


def restore(handle, request, root):
    store = VersionStore(root, handle["path"])
    item = store.entry(str(request.get("version_id", "")), verify=True)
    meta, rows, digest = _read(item["path"], item["sha256"])
    check(meta.get("id") and meta["id"] == handle["meta"].get("id"), "此版本属于另一个数据库。")
    check(meta.get("required_reaktoro_version") == handle["meta"].get("required_reaktoro_version"),
          "两个数据库要求的 Reaktoro 版本不同。")
    sid = request.get("species_id")
    previous = next((x for x in rows if x["id"] == sid), None)
    check(previous, "此版本中没有这条记录。")
    records = {x["id"]: x for x in deepcopy(handle["records"])}
    check(all(r["id"] == sid or r["name"] != previous["name"] for r in records.values()),
          "恢复的名称已被其他记录使用。")
    original = records.get(sid)
    records[sid] = repo.normalize_species(previous)
    if original and original["name"] != previous["name"]:
        rewrite_links(records.values(), original["name"], previous["name"])
    # A restored equation must still use the same upstream thermodynamic data.
    prior, after = _indexed(rows), _indexed(records.values())
    need, pending, seen = set(), list(previous["dependencies"]), set()
    while pending:
        name = pending.pop()
        if name in seen:
            continue
        seen.add(name)
        if name not in prior or name not in after or not _same_calculation(prior[name], after[name]):
            need.add(name)
        else:
            pending.extend(prior[name]["dependencies"])
    if need:
        return None, {"incompatible": sorted(need)}
    return list(records.values()), {"action": "species.restore", "source_revision": digest,
                                    "species_id": sid, "name": previous["name"],
                                    **({"old_name": original["name"]} if original and original["name"] != previous["name"] else {})}


def _impact(before, proposed, changes):
    by_id = {x["id"]: x for x in before}
    after = {x["id"]: x for x in proposed}
    changed = {c["id"] for c in changes}
    affected = {after[i]["name"] for i in changed if i in by_id and not _same_calculation(by_id[i], after[i])}
    reverse = defaultdict(set)
    for row in proposed:
        for parent in row["dependencies"]:
            reverse[parent].add(row["name"])
    seen, stack = set(affected), list(affected)
    while stack:
        for dep in reverse[stack.pop()] - seen:
            seen.add(dep)
            stack.append(dep)
    return sorted(affected), sorted(seen - affected)


def _preflight(handle, rows, names):
    """Build just the affected active records and their inputs, if the engine is installed."""
    from . import models
    from .loader import build_database
    if models.reaktoro is None or not names:
        return []
    index = _indexed(rows)
    pending, selected = list(names), {}
    while pending:
        name = pending.pop()
        if name not in selected and not index[name].get("disabled"):
            selected[name] = index[name]
            pending.extend(index[name]["dependencies"])
    if not selected:
        return []
    try:
        build_database(list(selected.values()), runtime_version=handle["meta"].get("required_reaktoro_version"))
    except Exception as exc:
        return [{"code": "MODEL_LOAD", "severity": "error", "message": "无法载入所选计算模型，请核对参数和 Reaktoro 版本。",
                 "detail": str(exc)[:1200]}]
    return []


def _preview(handle, request, root):
    before = handle["records"]
    kind = request.get("kind")
    if kind == "bulk":
        rows, audit = bulk(before, request)
    elif kind == "merge":
        rows, audit = merge(handle, request)
    elif kind == "restore":
        rows, audit = restore(handle, request, root)
    else:
        check(False)
    if rows is None:
        return {"changes": [], **audit}, None
    changes = audit_changes(before, rows)
    changed, dependents = _impact(before, rows, changes)
    added = [c["id"] for c in changes if c["event"] == "added"]
    updated = [c["id"] for c in changes if c["event"] == "updated"]
    issues = record_issues(rows) if changes and kind != "bulk" else []
    lookup = {row["id"]: row for row in rows}
    if (changed or added) and not any(x["severity"] == "error" for x in issues):
        issues.extend(_preflight(handle, rows, changed + dependents + [lookup[i]["name"] for i in added]))
    # The full record is available for inspection. Keep large reviews and the
    # durable audit compact when adding a whole dataset.
    display = []
    for event in changes:
        if event["event"] == "added":
            row = lookup[event["id"]]
            event = {**event, "formula": row["formula"], "state": row["state"]}
            if len(added) <= 20:
                event["fields"] = changed_fields(None, row)
        display.append(event)
    review = {"changes": display, "impacted": dependents, "calculations": changed, "issues": issues,
              "automatic": audit.get("automatic", []), "added": len(added), "updated": len(updated)}
    if not changes or any(issue["severity"] == "error" for issue in issues):
        return review, None
    audit.update(record_changes=changes, added_ids=added, updated_ids=updated)
    return review, (rows, audit)


def _digest(handle):
    return repo.fingerprint([handle["path"], handle["revision"], handle["records"], handle.get("pending_audit", [])])


def request(service, handle, data, root):
    require(not handle["read_only"], "READ_ONLY", "error.readOnly", "需要可编辑数据库")
    verify_revision(handle)
    action = data.get("action")
    if action == "references":
        return {"items": bibliography(handle["records"])}
    if action == "history":
        sid = data.get("species_id")
        check(any(row["id"] == sid for row in handle["records"]))
        store = VersionStore(root, handle["path"])
        listing = store.listing()
        return {"events": timeline(handle, sid), "versions": [
            {key: row.get(key) for key in ("id", "saved_at", "database_modified_at", "sha256")}
            for row in listing["entries"] if row.get("database_id") == handle["meta"].get("id")],
                "enabled": listing["settings"]["enabled"], "unavailable": listing["unavailable"]}
    if action in ("compare", "inspect"):
        meta, rows, digest = compare_file(handle, data)
        if action == "inspect":
            name = data.get("name")
            a, b = _indexed(handle["records"]).get(name), _indexed(rows).get(name)
            check(a or b, STALE)
            return {"fields": changed_fields(a, b)}
        return {"items": compare_records(handle["records"], rows), "revision": digest,
                "source": meta.get("name") or Path(data["path"]).stem}
    if action == "preview":
        handle.pop("_review", None)
        result, proposal = _preview(handle, data, root)
        if proposal:
            token = uuid.uuid4().hex
            handle["_review"] = (token, deepcopy(data), _digest(handle), repo.fingerprint(result))
            result["token"] = token
        return result
    check(action == "apply")
    info = handle.pop("_review", None)
    check(info and info[0] == data.get("token") and _digest(handle) == info[2], STALE)
    review, proposal = _preview(handle, info[1], root)
    check(proposal and repo.fingerprint(review) == info[3], STALE)
    records, audit = proposal
    verify_revision(handle)
    summary = service.summary({**handle, "records": records, "dirty": True})
    handle.update(records=records, dirty=True)
    handle.pop("validation", None)
    handle.setdefault("pending_audit", []).append(audit)
    return {"summary": summary, "updated": review["updated"], "added": review["added"]}
