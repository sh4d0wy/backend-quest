import hashlib, re

def fingerprint(f, code_window: str) -> str:
    norm = re.sub(r"\W+", " ", f.message.lower()).strip()
    code = re.sub(r"\s+", "", code_window)
    return hashlib.sha256(f"{f.path}|{norm}|{code}".encode()).hexdigest()[:16]
