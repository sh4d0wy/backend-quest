import math, random

def sample(logits: dict[str, float], temperature: float = 1.0,
           top_p: float = 1.0, top_k: int | None = None) -> str:
    if temperature == 0:                       # greedy
        return max(logits, key=logits.get)
    scaled = {t: z / temperature for t, z in logits.items()}
    m = max(scaled.values())
    exps = {t: math.exp(z - m) for t, z in scaled.items()}   # stable softmax
    total = sum(exps.values())
    probs = sorted(((t, e / total) for t, e in exps.items()),
                   key=lambda x: x[1], reverse=True)
    if top_k:
        probs = probs[:top_k]
    kept, cum = [], 0.0
    for t, p in probs:                          # nucleus: smallest set with sum >= top_p
        kept.append((t, p)); cum += p
        if cum >= top_p:
            break
    norm = sum(p for _, p in kept)
    return random.choices([t for t, _ in kept], [p / norm for _, p in kept])[0]

logits = {"Paris": 5.0, "Lyon": 2.5, "Rome": 2.0, "banana": -1.0}
print([sample(logits, 0.2) for _ in range(5)])   # almost always Paris
print([sample(logits, 1.5) for _ in range(5)])   # more variety
