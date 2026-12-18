def route_version(user_id: str, percent_new: int) -> str:
    import hashlib
    bucket = int(hashlib.sha256(user_id.encode()).hexdigest(), 16) % 100   # sticky per user
    return "v4" if bucket < percent_new else "v3"
