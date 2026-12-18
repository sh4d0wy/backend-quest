---
title: How LLMs Work (Transformers, Tokens, Context Window)
slug: how-llms-work
category: llm-fundamentals
order: 1
must: true
xp: 20
summary: A large language model predicts the next token from the tokens before it, using a transformer; the context window bounds how much it can see at once.
readingMinutes: 22
exercises: []
---

## TL;DR

- An LLM is a function from a sequence of **tokens** to a probability distribution over the **next token**. Generation is that function called in a loop (autoregression).
- The **transformer** uses **self-attention** so every token can look at every earlier token. Cost grows with context length.
- The **context window** is the maximum tokens (input plus output) the model handles in one request. The model is **stateless**: your code resends the whole conversation each call.
- Training has stages: **pretraining** (next-token prediction on huge text), then **post-training** (instruction tuning, preference tuning / RLHF-style methods) that makes it follow instructions.
- The model does not "look things up". It has compressed knowledge in weights plus whatever you put in the context. This one fact explains hallucination, RAG, and most prompt-engineering advice.

## The core loop

```mermaid
flowchart LR
  A[Prompt text] --> B[Tokenizer]
  B --> C[Token IDs]
  C --> D[Transformer]
  D --> E[Probabilities over vocabulary]
  E --> F{Sample or pick}
  F --> G[Next token]
  G -->|append| C
  G -->|stop token| H[Detokenize to text]
```

*Figure: generation appends one sampled token at a time and feeds the longer sequence back in until a stop token or the max-token limit.*

Two consequences matter for engineers:

1. **Output is produced sequentially.** Latency is roughly `time to first token + tokens * time per token`. Streaming exists because the first tokens are ready long before the last.
2. **Each step is a probability, not a fact.** The model picks (see [sampling parameters](/chapters/sampling-parameters)) among likely tokens. Fluent and wrong is a normal failure.

## Transformers in one page

A transformer is a stack of identical layers. Each layer has two parts:

- **Self-attention**: each token builds a weighted mix of the other tokens' representations. The weights ("which earlier tokens matter for this one?") are learned and computed from the tokens themselves, using query, key and value projections.
- **Feed-forward network**: a per-token nonlinear transform that stores much of the learned knowledge.

Tokens first become **embeddings** (vectors), and position information is added so word order matters. For text generation, models are **decoder-only** with a **causal mask**: a token may attend only to earlier tokens, which is what makes next-token training possible.

```mermaid
flowchart TB
  T[Token IDs] --> E[Embedding + position]
  E --> L1[Layer: self-attention then feed-forward]
  L1 --> L2[Layer ...]
  L2 --> LN[Layer N]
  LN --> H[Linear head, softmax]
  H --> P[Distribution over vocabulary]
```

*Figure: decoder-only transformer, N repeated layers between the embedding and the output head.*

Why you should care about attention as an engineer:

- Compute for attention grows roughly **quadratically** with sequence length in the naive form; production systems use optimizations, but long contexts still cost more time and money.
- The **KV cache** stores each past token's keys and values so decoding a new token does not recompute the whole prefix. This is why the first token (prefill, processes the whole prompt) is slower than later ones, and why [prompt caching](/chapters/prompt-caching-batching) can reuse a repeated prefix.
- Models attend unevenly across a long prompt. Retrieval from the middle of a very long context is often weaker than from the start or end ("lost in the middle"). Measure on your own task rather than trusting the advertised window.

## Training stages (what each gives you)

| Stage | Data / signal | What you get |
|-------|---------------|--------------|
| Pretraining | Trillions of tokens, predict next token | Language, facts, code, a "base model" that continues text |
| Instruction tuning (SFT) | Curated prompt and ideal-answer pairs | Follows instructions, chat format |
| Preference / RL-based tuning | Human or AI preferences, verifiable rewards | Helpfulness, refusals, tone, better reasoning and tool use |

The knowledge **cutoff** is where pretraining data ends. Anything after it (new library versions, last week's news) is unknown unless you supply it in context or via a tool.

## The context window

The window holds everything for one request: system prompt, tool definitions, conversation history, retrieved documents, and the model's own output (including reasoning tokens on thinking models).

```mermaid
flowchart LR
  subgraph W[Context window, e.g. 1M tokens]
    S[System + tools] --> H[History] --> R[Retrieved docs] --> U[User turn] --> O[Output budget]
  end
```

*Figure: the window is a shared budget, so a large retrieved context shrinks the room left for output.*

Rules of thumb:

- `input tokens + max output tokens <= window`. Hitting `max_tokens` truncates mid-sentence; check `stop_reason == "max_tokens"`.
- The API is **stateless**. A "conversation" is a list you resend. Cost per turn grows with history unless you truncate, summarize, use server-side compaction, or cache the stable prefix.
- A bigger window is not free: more tokens means more cost and latency, and often more distraction. Retrieve the right 5 chunks instead of pasting 500 pages (see RAG chapters).

```python
# pip install anthropic   (ANTHROPIC_API_KEY or `ant auth login` credentials)
import anthropic

client = anthropic.Anthropic()

history: list[dict] = []

def chat(user_text: str) -> str:
    history.append({"role": "user", "content": user_text})
    resp = client.messages.create(
        model="claude-sonnet-5-5",
        max_tokens=1024,
        system="You are a concise assistant.",
        messages=history,            # the WHOLE conversation, every call
    )
    if resp.stop_reason == "max_tokens":
        print("warning: answer truncated")
    text = next(b.text for b in resp.content if b.type == "text")
    history.append({"role": "assistant", "content": text})
    print(resp.usage.input_tokens, resp.usage.output_tokens)  # watch it grow
    return text

chat("My name is Dana.")
print(chat("What is my name?"))   # works only because we resent the history
```

## Reasoning models

Newer models can spend extra "thinking" tokens before the visible answer. That improves hard problems (math, multi-step code, planning) and costs tokens and latency; thinking tokens are billed as output. With Claude's current models you control depth with `output_config={"effort": ...}` and adaptive thinking rather than a fixed token budget. Default to low effort for simple routes and raise it only when an eval shows a gain.

## Real-world examples

- **Support bot forgets the user mid-chat**: history was trimmed to the last 4 turns to save money. Fix: summarize older turns, keep durable facts in a structured memory block.
- **"The model says our API has an endpoint that does not exist."** The cutoff plus plausible-sounding token prediction. Fix: put the real OpenAPI spec in context, or retrieve it.
- **Bill doubled after adding a 40-page policy to the system prompt**: every request pays for those tokens. Fix: prompt caching, or retrieval of only relevant sections.

## Trade-offs

| Choice | Upside | Downside |
|--------|--------|----------|
| Bigger context window | Fewer retrieval misses, simple pipelines | Higher cost and latency, attention dilution |
| Smaller, faster model | Cheap, low latency | Weaker reasoning and instruction following |
| Reasoning / high effort | Better on hard tasks | Slower and pricier, no gain on easy tasks |
| Stuff everything in context | Easy to build | Costly, noisy, hits limits |

## Common pitfalls

- Treating the model as a database or as having memory across calls.
- Forgetting output tokens count against the window and that reasoning tokens count as output.
- Assuming the advertised window equals the **effective** window for accurate recall.
- Ignoring `stop_reason`: `max_tokens` means a truncated answer, `refusal` means no usable content.
- Counting tokens with word counts or the wrong tokenizer (see [tokenization and cost](/chapters/tokenization-cost)).

## Interview questions

### Q: Explain how an LLM generates text.
The text is tokenized into IDs. The transformer maps the sequence to a probability distribution over the vocabulary for the next token. One token is chosen (greedy or sampled), appended, and the process repeats until a stop token or the length limit. It is autoregressive: each token depends on all previous ones, so generation is sequential.

### Q: What does self-attention do and why does it matter for cost?
Each token computes weights over the other tokens and mixes their value vectors, letting information flow across the sequence. Naive attention is quadratic in sequence length, so long prompts raise compute and memory. The KV cache avoids recomputing past tokens during decoding, which is why prefill is slow and per-token decode is faster.

### Q: The model is stateless. How do chatbots remember?
The application stores the conversation and resends it (or a summary of it) on every request. Memory is an application concern: truncation, summarization, retrieval of past facts, or provider features like compaction.

### Q: Why do LLMs hallucinate?
They are trained to produce likely continuations, not to verify truth, and they have no built-in notion of "I do not know" unless post-training teaches it. When the needed fact is absent or weakly represented, a fluent but wrong continuation is the likely one. Mitigate with grounding (RAG), citations, tools, and evals (see [hallucination mitigation](/chapters/hallucination-mitigation)).

### Q: Is a 1M-token context a replacement for RAG?
Usually not. Cost and latency scale with tokens, recall degrades on very long inputs, and you cannot fit most corporate corpora anyway. Long context is great for single large documents; RAG is for selecting the relevant slice from a big corpus. Often you use both.

## Further reading

- "Attention Is All You Need" (Vaswani et al., 2017).
- Andrej Karpathy, "Let's build GPT: from scratch" and "Intro to Large Language Models" videos.
- "Lost in the Middle: How Language Models Use Long Contexts" (Liu et al., 2023).
- Anthropic docs: Messages API, context windows, extended/adaptive thinking.

## Hands-on practice

Observe statelessness and the token budget on a real API.

### Setup

- Python 3.12+, `pip install anthropic`, credentials via `ant auth login` or `ANTHROPIC_API_KEY`.
- A scratch file `chat.py` with the `chat()` function above.

### Steps

1. Run the two-turn name example and print `usage.input_tokens` after each call.
2. Remove `history` (send only the latest message) and confirm the model no longer knows the name.
3. Add 10 more turns; plot or print input tokens per turn and note the growth.
4. Set `max_tokens=20` on a request for a long explanation and confirm `stop_reason == "max_tokens"`.
5. Implement a simple policy: keep the system prompt plus the last 6 messages, and compare the token curve.

### Done when

- [ ] You can show, with numbers, that input tokens grow with each turn.
- [ ] You reproduced "forgetting" by dropping history and explain why.
- [ ] You triggered and handled `max_tokens` truncation in code.
- [ ] You can explain in two sentences why the first token is slower than later ones.

### Stretch

Add a summarization step: when history exceeds 2,000 input tokens, ask the model to summarize the oldest turns and replace them.
