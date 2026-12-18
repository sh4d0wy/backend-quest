---
title: Sampling Parameters (Temperature, Top-p)
slug: sampling-parameters
category: llm-fundamentals
order: 3
must: true
xp: 20
summary: Temperature, top-p and top-k reshape the next-token distribution to trade determinism for variety; some newer models fix them and expose effort instead.
readingMinutes: 16
exercises: []
---

## TL;DR

- At each step the model outputs **logits** (scores) for every token. **Softmax** turns them into probabilities. A **sampler** picks one.
- **Temperature** rescales logits: low = sharper and more deterministic, high = flatter and more random. `0` approximates greedy decoding.
- **Top-k** keeps only the k most likely tokens. **Top-p (nucleus)** keeps the smallest set whose probabilities sum to p. Both cut the unlikely tail.
- Even at temperature 0, outputs are **not guaranteed identical** across calls (batching, floating-point and infrastructure effects).
- Some current models **do not let you set** these. For Claude Opus 5.5, Sonnet 5.5 and Haiku 5.5, sending non-default `temperature`/`top_p`/`top_k` returns a 400, and per the platform's API versioning these parameters are being rejected on every model from API version 2026-10-21. Verify in the docs for your model and use prompt design, structured outputs and `effort` instead. Open-weight and other-vendor models still expose them.

## The math, briefly

For logits `z_i`, probability with temperature `T` is `p_i = exp(z_i / T) / sum_j exp(z_j / T)`.

```python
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
```

```mermaid
flowchart LR
  L[Logits] --> T[Divide by temperature]
  T --> S[Softmax]
  S --> K[Top-k filter]
  K --> P[Top-p filter]
  P --> R[Renormalize and sample]
```

*Figure: the usual sampling pipeline; each stage is optional and some providers apply them in a fixed order.*

## Choosing values (on models that allow it)

| Task | Temperature | Notes |
|------|-------------|-------|
| Extraction, classification, SQL, tool calls | 0 to 0.2 | Want repeatable, schema-valid output |
| Q&A over documents | 0 to 0.3 | Low creativity reduces embellishment |
| Chat, summarization | 0.3 to 0.7 | Natural but stable |
| Brainstorming, creative writing | 0.8 to 1.2 | Variety, then rank or filter |
| Best-of-n / self-consistency | 0.7 to 1.0 | Diversity across samples is the point |

Guidance: change **one** of temperature or top-p, not both. Penalties (`frequency_penalty`, `presence_penalty` on some APIs) discourage repetition and are provider-specific.

## When the knob is not there

Newer reasoning-capable models manage their own decoding. On the Claude models named above, you shape behavior with:

- clear prompts and examples ([prompt engineering](/chapters/prompt-engineering)),
- structured outputs to constrain format ([structured outputs](/chapters/structured-outputs)),
- `output_config={"effort": "low" | "medium" | "high" | ...}` to trade depth against tokens,
- self-consistency done in your code: call N times and vote or rank (diversity then comes from the model's own variation).

```python
import anthropic

client = anthropic.Anthropic()

resp = client.messages.create(
    model="claude-sonnet-5-5",
    max_tokens=512,
    output_config={"effort": "low"},     # no temperature here: it is not accepted on this model
    messages=[{"role": "user", "content": "Classify sentiment: 'Shipping was slow but support fixed it.'"}],
)
```

## Real-world examples

- **Invoice extractor** flaked 1 in 50 runs on malformed JSON at temperature 0.9. Dropping to 0 plus schema-constrained output made it effectively deterministic.
- **Marketing copy tool**: generates 5 drafts at temperature 1.0, then a cheap judge model picks the best. Diversity first, selection second.
- **Flaky test suite for an LLM feature**: assertions on exact strings failed randomly even at temperature 0. They switched to assertions on parsed fields and rubric-based evals ([eval fundamentals](/chapters/eval-fundamentals-golden-sets)).

## Trade-offs

- Low temperature: reproducible, but can loop or be bland and cannot recover from a poor early token.
- High temperature: creative, but more factual errors and format breaks.
- Determinism via seed (where offered) helps debugging but is best-effort only.

## Common pitfalls

- Believing `temperature=0` means deterministic output and writing exact-match tests against it.
- Setting both temperature and top-p high, compounding randomness.
- Copy-pasting sampling params from an old config onto a model that rejects them, causing 400 errors in production.
- Using high temperature for tool-calling or JSON, where one wrong token breaks parsing.

## Interview questions

### Q: What does temperature do mathematically?
It divides the logits before softmax. T below 1 sharpens the distribution toward the top token, T above 1 flattens it, T approaching 0 becomes argmax (greedy).

### Q: Top-p versus top-k?
Top-k keeps a fixed number of candidates regardless of confidence. Top-p keeps a variable number: few when the model is confident, many when it is uncertain. Top-p adapts better to context.

### Q: Is temperature 0 deterministic?
Not strictly. Parallel reductions in floating point, batching, kernel choice and provider infrastructure can change results. Design systems that tolerate small variation.

### Q: How do you get diverse but good answers?
Sample several candidates at moderate-high temperature, then rank them with a verifier, judge, or majority vote (self-consistency).

### Q: A provider rejects your temperature param. What now?
Check the model's docs: some models fix sampling. Remove the parameter, steer with prompts, structured outputs and effort, and if you truly need sampling control, use a model or deployment that exposes it.

## Further reading

- Holtzman et al., "The Curious Case of Neural Text Degeneration" (nucleus sampling).
- Wang et al., "Self-Consistency Improves Chain of Thought Reasoning".
- Hugging Face blog: "How to generate text".
- Your provider's API reference for supported parameters per model.

## Hands-on practice

Feel the knobs on a toy distribution, then see them on a real model that supports them.

### Setup

- Python 3.12+, the `sample()` function above in `sampling.py`. Optional: `pip install ollama` with a local model, or any API that accepts temperature.

### Steps

1. Run `sample()` 1,000 times at temperatures 0.1, 0.7, 1.0, 2.0 and print the frequency of each token.
2. Add top-p 0.9 and top-k 2 and compare how the tail disappears.
3. If you have a local open model (for example via Ollama), ask for a one-line product name 10 times at temperature 0 and at 1.0.
4. On a Claude model, try sending `temperature=0.5` and record the error (or acceptance) for your model; note it in a comment.
5. Implement self-consistency: ask a math word problem 5 times and majority-vote the final number.

### Done when

- [ ] You have a frequency table showing temperature changing the distribution.
- [ ] You can explain why top-p adapts and top-k does not.
- [ ] You observed that low temperature is still not byte-identical (or explain why you might see it).
- [ ] Your majority-vote function beats a single sample on at least a few problems, or you can explain why not.
