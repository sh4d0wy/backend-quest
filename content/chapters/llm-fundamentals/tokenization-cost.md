---
title: Tokenization & Cost
slug: tokenization-cost
category: llm-fundamentals
order: 2
must: true
xp: 20
summary: Models read and bill in tokens, not characters or words; know how text maps to tokens so you can budget context, latency and money.
readingMinutes: 18
exercises: []
---

## TL;DR

- A **token** is a chunk of text (a word, part of a word, punctuation, or even bytes) from a fixed vocabulary learned by an algorithm such as **BPE** (byte-pair encoding).
- Providers bill **per million tokens**, with separate prices for **input**, **output** (usually several times pricier), and cached input. Reasoning/thinking tokens bill as output.
- English averages roughly 4 characters or 0.75 words per token. Code, JSON, non-English text, numbers and emoji usually cost more tokens per character.
- **Different models use different tokenizers.** Count with the provider's own tool (for Claude, `client.messages.count_tokens`), not with another vendor's library.
- Cost per request = `input_tokens * in_price + output_tokens * out_price`. Multiply by traffic. Estimate before you ship.

## How tokenization works

```mermaid
flowchart LR
  A["'Unbelievable!'"] --> B[Normalize to bytes]
  B --> C[Apply learned merges: BPE]
  C --> D["['Un', 'believ', 'able', '!']"]
  D --> E["IDs [3118, 41930, 481, 0]"]
```

*Figure: text is split by learned merge rules into subword pieces, each mapped to an integer ID (IDs here are illustrative).*

BPE starts from bytes (or characters) and repeatedly merges the most frequent adjacent pair until the vocabulary reaches a target size (tens to hundreds of thousands of entries). Common words become single tokens; rare words split into pieces; unseen text falls back to bytes, so nothing is "out of vocabulary".

Surprising consequences:

- Leading spaces and capitalization change tokenization: `" cat"` and `"cat"` differ.
- Models are weak at character-level tasks (counting letters, reversing strings) partly because they see tokens, not characters.
- Large numbers and long IDs fragment into many tokens, hurting both cost and arithmetic reliability.
- The same sentence in Hindi or Japanese may need several times the tokens of English, so multilingual products cost more per user.

## Counting tokens correctly

```python
import anthropic

client = anthropic.Anthropic()

system = "You are a support agent for Acme."
messages = [{"role": "user", "content": "Where is my order #A-99231?"}]

# Exact count from the provider, before sending a billable generation.
count = client.messages.count_tokens(
    model="claude-sonnet-5-5",
    system=system,
    messages=messages,
)
print("input tokens:", count.input_tokens)
```

After a real call, trust `response.usage` (`input_tokens`, `output_tokens`, and cache fields) as the source of truth for billing and metrics. For OpenAI-family models, the open-source `tiktoken` library tokenizes locally; it will give wrong counts for other vendors' models.

## Cost model

Prices change often and vary by model; the numbers below are the list prices seen in late 2026 for illustration only. Always check the provider pricing page.

| Model tier (example) | Input $/1M | Output $/1M |
|----------------------|-----------|-------------|
| Small and fast (Haiku-class) | 0.10 | 0.50 |
| Mid (Sonnet-class) | 2.00 | 10.00 |
| Large (Opus-class) | 4.00 | 20.00 |

```python
def cost_usd(inp: int, out: int, in_price: float, out_price: float) -> float:
    return inp / 1e6 * in_price + out / 1e6 * out_price

# 100k requests/day, 3,000 input + 400 output tokens each, mid-tier
daily = 100_000 * cost_usd(3_000, 400, 2.00, 10.00)
print(f"${daily:,.0f}/day")   # 100k * (0.006 + 0.004) = $1,000/day
```

Note the shape: output is 5x the per-token price, but input is 7.5x the volume, so input dominates here. This is why trimming prompts and caching the stable prefix ([prompt caching](/chapters/prompt-caching-batching)) pays off.

## Levers to cut cost (in order of ease)

```mermaid
flowchart TD
  A[High LLM bill] --> B[Measure tokens per route with usage logs]
  B --> C[Cache stable prefix]
  C --> D[Trim prompt and retrieved context]
  D --> E[Cap max_tokens, ask for terse output]
  E --> F[Route easy requests to a smaller model]
  F --> G[Batch non-urgent work, about 50% off on many providers]
```

*Figure: cheap, low-risk levers first; model downgrades last, and only with an eval that proves quality holds.*

## Real-world examples

- A RAG app pasted 20 chunks of 800 tokens (16k tokens) per query. Dropping to the top 5 reranked chunks cut input cost about 70% with no measured quality loss.
- A JSON-heavy tool result (pretty-printed, with every field) cost thousands of tokens per call in an agent loop. Returning only needed fields and compact JSON halved agent cost.
- A Japanese-language launch was budgeted from English token averages and ran about 2x over. They measured with `count_tokens` on real traffic before the next launch.

## Trade-offs

- **Shorter prompts** save money but risk dropping instructions that prevent errors. Compress with evals, not by feel.
- **Capping output** (`max_tokens`) bounds cost but truncates answers; prefer instructing brevity plus a safety cap.
- **Cheaper model** lowers cost but can raise retries and failures, which erases the savings. Judge cost per **successful task**, not per request.

## Common pitfalls

- Estimating with `len(text)/4` for budget-critical logic, or with the wrong vendor's tokenizer.
- Forgetting tool definitions, system prompts and history are input tokens on **every** call.
- Ignoring reasoning tokens, which can dominate output on thinking models.
- No per-route or per-tenant usage logging, so nobody knows what is expensive.
- Letting an agent loop run unbounded (see agent cost control chapters).

## Interview questions

### Q: What is a token and why not just use words?
A token is a vocabulary unit produced by a subword algorithm like BPE. Subwords keep the vocabulary finite while still representing any text (rare words split into known pieces, bytes as fallback). Words would need an enormous vocabulary and fail on typos and new words.

### Q: How would you estimate monthly LLM cost for a new feature?
Sample real inputs, count input and output tokens with the provider's counter, multiply by prices and projected requests, add tool-loop multiplicity and retries, then subtract expected cache hits. Present a range and instrument usage from day one.

### Q: Why is output more expensive than input?
Output tokens are generated sequentially, each needing a forward pass, while input tokens are processed in parallel during prefill. So output uses more compute time per token.

### Q: Why can the same text have different token counts across models?
Each model family trains its own tokenizer with its own vocabulary and merge rules. Counts differ, so use the target model's counter.

### Q: Name three ways to reduce token spend without changing the model.
Cache the static prefix, trim or rerank retrieved context, compact tool outputs, cap and tune output length, and batch offline workloads.

## Further reading

- Sennrich et al., "Neural Machine Translation of Rare Words with Subword Units" (BPE for NLP).
- Andrej Karpathy, "Let's build the GPT Tokenizer".
- Provider docs: token counting and pricing pages (Anthropic, OpenAI).
- OpenAI `tiktoken` repository.

## Hands-on practice

Build a tiny cost calculator and test it against real usage numbers.

### Setup

- Python 3.12+, `pip install anthropic`, credentials configured.

### Steps

1. Write `tokens.py` that takes a text file path and prints `count_tokens` for a fixed model.
2. Run it on an English paragraph, the same paragraph translated, a JSON blob, and a code file. Tabulate tokens per character.
3. Make a real request with the same input and compare `usage.input_tokens` to your pre-count.
4. Add `cost_usd()` with prices you copy from the provider pricing page, and print cost per request and per 100k requests.
5. Pretty-print versus minify the JSON blob and record the saving.

### Done when

- [ ] Your counts match `usage.input_tokens` within a few tokens.
- [ ] You can state tokens-per-character for four text types from your data.
- [ ] Your calculator reports daily cost for a traffic assumption you chose.
- [ ] You identified which of your four inputs is most expensive per character and why.
