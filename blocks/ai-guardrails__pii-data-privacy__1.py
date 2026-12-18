import re

EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
CARD = re.compile(r"\b\d(?:[ -]?\d){12,18}\b")

def luhn_ok(number: str) -> bool:
    digits = [int(c) for c in number if c.isdigit()][::-1]
    total = sum(d if i % 2 == 0 else (d * 2 - 9 if d * 2 > 9 else d * 2) for i, d in enumerate(digits))
    return len(digits) >= 13 and total % 10 == 0

def redact(text: str) -> str:
    text = EMAIL.sub("[EMAIL]", text)
    return CARD.sub(lambda m: "[CARD]" if luhn_ok(m.group()) else m.group(), text)
