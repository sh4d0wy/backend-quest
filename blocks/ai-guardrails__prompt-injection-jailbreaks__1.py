import re
from urllib.parse import urlparse

ALLOWED_HOSTS = {"docs.example.com", "cdn.example.com"}
URL_RE = re.compile(r"https?://[^\s)\"'>]+")

def strip_untrusted_links(text: str) -> str:
    def repl(m: re.Match) -> str:
        host = urlparse(m.group(0)).hostname or ""
        return m.group(0) if host in ALLOWED_HOSTS else "[link removed]"
    return URL_RE.sub(repl, text)
