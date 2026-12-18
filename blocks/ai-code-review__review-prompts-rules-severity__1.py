def should_post(f, *, min_conf=0.75) -> bool:
    if f.severity == "nit":
        return False
    if f.severity in ("critical", "major"):
        return f.confidence >= min_conf - 0.15   # lower bar for serious issues
    return f.confidence >= min_conf
