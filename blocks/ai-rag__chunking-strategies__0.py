import re

SEPARATORS = ["\n## ", "\n\n", "\n", ". ", " "]

def split(text: str, max_chars: int = 1500, seps: list[str] = SEPARATORS) -> list[str]:
    """Split on the biggest separator first; recurse with smaller ones on oversize pieces."""
    if len(text) <= max_chars:
        return [text]
    if not seps:  # nothing left to split on: hard cut
        return [text[i:i + max_chars] for i in range(0, len(text), max_chars)]
    sep, rest = seps[0], seps[1:]
    out: list[str] = []
    buf = ""
    for part in (p for p in text.split(sep) if p):
        if len(buf) + len(sep) + len(part) <= max_chars:   # still fits: keep merging
            buf = f"{buf}{sep}{part}" if buf else part
            continue
        if buf:
            out.append(buf)
        if len(part) > max_chars:                           # too big alone: go finer
            out.extend(split(part, max_chars, rest))
            buf = ""
        else:
            buf = part
    if buf:
        out.append(buf)
    return out
