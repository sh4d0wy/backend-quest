import tiktoken

enc = tiktoken.get_encoding("cl100k_base")  # a stand-in tokenizer: use your model's if different

def count(text: str) -> int:
    return len(enc.encode(text))

def assemble(chunks: list[dict], budget_tokens: int = 3000) -> tuple[str, dict[str, dict]]:
    """chunks: [{'id','text','source','page'}], best first. Returns (context, id -> chunk)."""
    seen: set[str] = set()
    used: list[tuple[str, dict]] = []
    total = 0
    for c in chunks:
        key = " ".join(c["text"].split()).lower()[:200]   # cheap near-duplicate key
        if key in seen:
            continue
        cost = count(c["text"]) + 20                        # +20 for the label/header
        if total + cost > budget_tokens:
            break
        seen.add(key)
        label = f"S{len(used) + 1}"
        used.append((label, c))
        total += cost
    context = "\n\n".join(
        f"[{label}] {c['source']} p.{c.get('page', '?')}\n{c['text']}" for label, c in used
    )
    return context, {label: c for label, c in used}
