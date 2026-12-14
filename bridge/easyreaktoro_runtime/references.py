from __future__ import annotations

import re


def phreeqc_references(contents: str) -> list[dict[str, str]]:
    """Extract only reference text that is actually present in an embedded file."""
    lines = contents.splitlines()
    explicit = []
    for line in lines:
        value = re.sub(r"^\s*#\s?", "", line).strip()
        if re.match(r"ref\.\s*\d+\s*:", value, re.I):
            explicit.append(value)
    if explicit:
        return [{"raw": item, "kind": "database-reference", "verified_from": "embedded PHREEQC contents"} for item in explicit]
    start = next((i for i, line in enumerate(lines) if re.search(r"\breferences?\b", line, re.I)), None)
    if start is None:
        return []
    block = []
    for line in lines[start + 1:]:
        value = re.sub(r"^\s*#\s?", "", line).strip()
        if value:
            block.append(value)
    joined = "\n".join(block)
    records = [x.strip() for x in re.split(r"\n\s*\n|\n(?=[A-Z][^\n]{0,80}\b(?:19|20)\d{2}\b)", joined) if x.strip()]
    return [{"raw": item, "kind": "database-reference", "verified_from": "embedded PHREEQC contents"} for item in records]


def reference_tokens(contents: str, species_name: str) -> list[str]:
    matches = []
    for line in contents.splitlines():
        if species_name.lower() in line.lower() and re.search(r"\bref\.?\s*[:=]?\s*[\w.-]+", line, re.I):
            matches.extend(x.group(0) for x in re.finditer(r"\bref\.?\s*[:=]?\s*[\w.-]+", line, re.I))
    return sorted(set(matches))


def _readable_source(raw: str) -> str:
    """Recognise legacy DOS Cyrillic misread as Windows-1252. Never edit the stored citation."""
    if not re.search(r"[\x80-\xbf\u0152\u0153\u2018-\u2022]", raw):
        return raw
    try:
        # Some C1 bytes are undefined in Windows-1252 and were kept verbatim.
        data = bytes(ord(c) if ord(c) < 256 else c.encode("cp1252")[0] for c in raw)
        decoded = data.decode("cp866")
    except UnicodeError:
        return raw
    cyrillic = len(re.findall("[А-Яа-яЁё]", decoded))
    if (cyrillic >= 12 and cyrillic >= sum(not c.isascii() for c in raw) * .72
            and re.search("[А-Яа-яЁё]{5}", decoded) and not re.search("[─-╿]", decoded)):
        return decoded
    return raw


def display_references(references):
    """A separate presentation copy keeps source bytes and edit round trips intact."""
    result = []
    for ref in references:
        entry = dict(ref) if isinstance(ref, dict) else {"raw": str(ref)}
        if entry.get("kind") == "species-reference-token":
            continue
        raw = str(entry.get("raw") or "")
        cleaned = re.sub(r"(?im)^[ \t]*reference not found[.!]?[ \t]*\r?$", "", raw).strip()
        if entry.get("kind") == "source-record" and cleaned:
            decoded = _readable_source(cleaned)
            if cleaned != decoded:
                entry["original_text"] = raw
                cleaned = decoded
        entry["raw"] = cleaned
        if any(str(entry.get(k) or "").strip() for k in (
                "raw", "citation", "text", "authors", "title", "doi", "journal")):
            result.append(entry)
    return result
