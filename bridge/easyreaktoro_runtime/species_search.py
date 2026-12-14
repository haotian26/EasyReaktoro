"""Deterministic species lookup without changing database record order."""
import unicodedata
from .references import display_references


def text(value):
    return unicodedata.normalize('NFKC', str(value or '')).replace('−', '-').strip()


def model_terms(record):
    model = record.get("model") or {}
    labels = [text(model.get(k)) for k in ("type", "native_type", "kind")]
    if model.get("kind") == "mrb" or any("ryzhenko" in label.casefold() for label in labels):
        labels += ["MRB", "Modified Ryzhenko Bryzgalin"]
    if model.get("type") == "extended-maier-kelley" or model.get("kind") == "piecewise-cp":
        labels += ["EMK", "Extended Maier Kelley"]
    if model.get("type") == "akinfiev-diamond" or model.get("kind") == "akinfiev-diamond":
        labels += ["AD", "Akinfiev Diamond"]
    return labels


def search_records(records, args):
    query = text(args.get('query', ''))
    folded = query.casefold()
    terms = folded.split()
    state = str(args.get('state', 'All'))
    model = str(args.get('model', 'All'))
    elements = set(str(e) for e in args.get('elements', []) if e)
    found = []
    for record in records:
        if state != 'All' and record['state'] != state:
            continue
        if model.casefold() != 'all' and model.casefold() not in {m.casefold() for m in model_terms(record)}:
            continue
        if not elements.issubset(record.get('composition', {})):
            continue
        if not terms:
            found.append((0, record['name'].casefold(), str(record.get('id') or ''), record))
            continue
        names = [text(record.get(k)) for k in ('name', 'formula', 'original_name')]
        aliases = record.get('provenance', {}).get('aliases', [])
        if isinstance(aliases, list):
            names.extend(text(a) for a in aliases if isinstance(a, str))
        names = [n for n in names if n]
        lower = [n.casefold() for n in names]
        provenance = record.get('provenance', {})
        haystack = ' '.join([*lower, *model_terms(record),
            text(provenance.get('source')), text(provenance.get('provider')),
            text(provenance.get('display_source')), text(provenance.get('database')),
            *(text(ref.get(key)) for ref in display_references(record.get('references') or [])
              for key in ('raw', 'citation', 'text', 'title', 'authors', 'journal', 'year', 'doi') if ref.get(key)),
            text(record.get('notes')), text(record.get('tags'))]).casefold()
        if terms and not all(term in haystack for term in terms):
            continue
        # CO and Co stay distinct in the highest rank; broad lookup remains forgiving.
        rank = (0 if query in names else 1 if folded in lower else
                2 if any(n.startswith(query) for n in names) else
                3 if any(n.startswith(folded) for n in lower) else
                4 if any(folded in n for n in lower) else 5) if query else 0
        found.append((rank, record['name'].casefold(), str(record.get('id') or ''), record))
    return [entry[3] for entry in sorted(found, key=lambda entry: entry[:3])]
