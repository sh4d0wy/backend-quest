import re

HUNK = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@")

def annotate(patch: str) -> str:
    """Prefix added/context lines with their new-file line number."""
    out, new_line = [], 0
    for raw in patch.splitlines():
        m = HUNK.match(raw)
        if m:
            new_line = int(m.group(1))
            out.append(raw)
        elif raw.startswith("-"):
            out.append(f"     {raw}")            # removed: no new-file number
        else:
            out.append(f"{new_line:5d} {raw}")   # '+' or ' ' lines
            new_line += 1
    return "\n".join(out)
