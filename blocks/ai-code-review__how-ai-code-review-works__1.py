def pack(sections: list[tuple[str, str, int]], budget_tokens: int, count) -> str:
    """sections: (label, text, priority) with lower priority number = more important."""
    used, parts = 0, []
    for label, text, _ in sorted(sections, key=lambda s: s[2]):
        n = count(text)
        if used + n > budget_tokens:
            continue                      # shortcut: skip, do not truncate mid-code
        parts.append(f"### {label}\n{text}")
        used += n
    return "\n\n".join(parts)
