---
title: Chunking Strategies
slug: chunking-strategies
category: ai-rag
order: 2
must: true
xp: 20
summary: How to split documents into retrievable pieces (fixed, recursive, structure-aware, semantic, parent-child), sizes and overlap, and how chunking decides retrieval quality.
readingMinutes: 13
exercises: []
---

## TL;DR

- A **chunk** is the unit you embed, retrieve and put in the prompt. Chunking is the highest-leverage knob in a RAG system and the one most often skipped.
- Too big: the vector is a blurry average, you waste tokens. Too small: the chunk loses context ("it", "the above") and cannot answer alone.
- Start with **recursive splitting by structure** (headings, paragraphs, sentences) at roughly **200 to 500 tokens** with **10 to 15% overlap**, then tune against an eval set.
- Better still: **structure-aware** (Markdown headings, code functions, table rows) and **parent-child** (retrieve small, return the larger parent).
- Always store **metadata** (source, title, section path, page, ACL, version): it powers filtering and citations.

## Why chunking matters

Embedding models turn a passage into one vector. If a passage covers three topics, its vector sits between them and matches none well. If it is a fragment, the right words are missing. Retrieval quality is therefore capped by how well chunks line up with how people ask questions.

```mermaid
flowchart LR
    D["Document"] --> P["Parse (PDF, HTML, MD)"]
    P --> S["Split by structure"]
    S --> O["Add overlap + context header"]
    O --> M["Attach metadata"]
    M --> E["Embed + index"]
```
*Figure: chunking is a pipeline of parse, split, enrich, then embed; parsing errors upstream cannot be fixed downstream.*

## Strategies

| Strategy | How | Use when | Weakness |
|----------|-----|----------|----------|
| Fixed size | Every N tokens/characters | Quick baseline, uniform text | Cuts sentences and tables in half |
| Recursive | Try separators in order: headings, blank line, newline, sentence, word | Default for prose | Ignores semantics across boundaries |
| Structure-aware | Split on Markdown/HTML headings, code functions, table rows | Docs, wikis, code | Needs a per-format parser |
| Semantic | Embed sentences, split where similarity drops | Long unstructured text | Extra embedding cost, unstable boundaries |
| Sliding window + overlap | Windows share N tokens with the neighbour | Answers straddle boundaries | Duplicates, larger index |
| Parent-child | Embed small children, return the parent section | Precise match plus rich context | More storage and a lookup step |

### A recursive splitter in plain Python

```python
import re

SEPARATORS = ["\n## ", "\n\n", "\n", ". ", " "]

def split(text: str, max_chars: int = 1500, seps: list[str] = SEPARATORS) -> list[str]:
    """Split on the biggest separator first; recurse with smaller ones on oversize pieces."""
    if len(text) <= max_chars:
        return [text]
    if not seps:  # nothing left to split on: hard cut
        return [text[i:i + max_chars] for i in range(0, len(text), max_chars)]
    sep, rest = seps[0], seps[1:]
    out: list[str] = []
    buf = ""
    for part in (p for p in text.split(sep) if p):
        if len(buf) + len(sep) + len(part) <= max_chars:   # still fits: keep merging
            buf = f"{buf}{sep}{part}" if buf else part
            continue
        if buf:
            out.append(buf)
        if len(part) > max_chars:                           # too big alone: go finer
            out.extend(split(part, max_chars, rest))
            buf = ""
        else:
            buf = part
    if buf:
        out.append(buf)
    return out
```

In production most teams use a library splitter (for example LangChain's `RecursiveCharacterTextSplitter` or LlamaIndex's node parsers) rather than maintaining this; the point is the **fallback ladder** from big separators to small ones.

### Add context to every chunk

A chunk reading "It supports retries up to 3 times." is useless alone. Prefix each chunk with its **title and heading path** before embedding (and keep the original text for display):

```python
def with_context(doc_title: str, headings: list[str], text: str) -> str:
    return f"{doc_title} > {' > '.join(headings)}\n{text}"
```

This one trick (sometimes called contextual chunk headers; Anthropic's "contextual retrieval" generates a short LLM-written situating blurb per chunk) often moves recall more than switching embedding models.

### Parent-child retrieval

```mermaid
flowchart TD
    Doc["Section (parent, 1500 tokens)"] --> C1["Child 1 (200 tokens)"]
    Doc --> C2["Child 2 (200 tokens)"]
    Doc --> C3["Child 3 (200 tokens)"]
    Q["Query"] -->|"matches"| C2
    C2 -->|"return parent"| Doc
```
*Figure: search on small precise children, but hand the model the whole parent section for context.*

## Choosing sizes

There is no universal number. Heuristics:

- Match the **question**: factoid lookups like small chunks; "explain how X works" needs bigger ones.
- Stay under your embedding model's max input, and well under it for quality.
- Count in **tokens**, not characters (see [tokenization](/chapters/tokenization-cost)).
- Tune on an eval set: try 128/256/512/1024 tokens, measure recall@k and answer faithfulness.

## Special content

- **Tables**: keep a row with its header; or render the table to a sentence per row. Never split mid-row.
- **Code**: split by function/class (tree-sitter or `ast`), keep the signature and docstring together, include the file path.
- **PDFs**: parsing is the real problem: multi-column layouts, headers/footers repeated on every page, scanned images needing OCR. Inspect parsed text before chunking.
- **Chat/tickets**: chunk by conversation turns or by resolved thread, with timestamps.

## Real-world examples

- A docs bot moved from 1000-character fixed chunks to heading-based chunks with a "Page > Section" prefix and saw fewer "right page, wrong paragraph" misses.
- A contract tool embeds clause-level children and returns the whole numbered section as parent, because answers need the surrounding definitions.
- A code assistant chunks per function with the import block and class name attached, so retrieved snippets are runnable context.

## Trade-offs

- **Smaller chunks**: higher precision, lower context, bigger index, more rows to rerank.
- **Overlap**: protects boundary-straddling answers but inflates storage and creates near-duplicates in top-k (dedupe by source/position).
- **Semantic chunking**: better boundaries, but costs embeddings at ingest and is harder to reproduce; many teams find structure-aware splitting plus headers is enough.
- **Re-chunking** means re-embedding everything; version your chunker so you know which index a chunk came from.

## Common pitfalls

- Chunking raw PDF text without checking it (headers, page numbers and hyphenation glued in).
- No metadata, so you cannot filter by tenant, date or doc type, or cite a page.
- Splitting inside code blocks, tables or lists.
- Identical overlap everywhere creating many near-duplicate hits; the model sees the same sentence three times.
- Changing chunk size without re-running evals.

## Interview questions

### Q: How do you choose chunk size?
Start from the questions (short factoids vs long explanations), the embedding model limit, and the budget for context tokens. Pick a baseline like 300 tokens with 10% overlap, then sweep sizes against a labelled question set measuring recall@k and faithfulness. The best size is data-dependent.

### Q: What is overlap for, and what does it cost?
It keeps an answer that straddles a boundary retrievable in at least one chunk. Cost: more storage, duplicate-ish results, so dedupe or merge adjacent hits.

### Q: What is parent-child (small-to-big) retrieval?
Embed small child chunks for precise matching, but store a pointer to a larger parent (section) and pass the parent to the LLM. You get precision in search and context in generation.

### Q: Why prepend document title and headings to chunks?
Chunks often lack the subject ("it", "this endpoint"). The heading path restores it, making the embedding match more queries and the retrieved text interpretable.

### Q: How would you chunk source code?
By syntactic unit (function/class) using a parser, with file path, language, and surrounding class/imports as context; never by fixed characters.

## Further reading

- Anthropic, *Contextual Retrieval* (blog), and the LangChain / LlamaIndex text-splitter docs.
- Greg Kamradt, "5 Levels of Text Splitting" (talk/notebook).
- Related chapters: [RAG Architecture](/chapters/rag-architecture), [Retrieval & Reranking](/chapters/retrieval-reranking), [Context Assembly & Citations](/chapters/context-assembly-citations), [Ingestion Pipelines & Freshness](/chapters/rag-ingestion-freshness).

## Hands-on practice

Measure how chunk size changes retrieval on your own corpus. The goal is to replace opinions with numbers.

### Setup

Python 3.12+, `uv add numpy tiktoken` plus an embedding provider or local model. A folder of 10 to 30 documents (Markdown is easiest).

### Steps

1. Write 15 questions whose answer sits in exactly one place; record `(question, source file, a phrase that must appear)` in `eval.json`.
2. Implement chunkers for 128, 256, 512 and 1024 tokens (use `tiktoken` to count) with 10% overlap.
3. For each size, embed, index in memory, and compute **hit@3**: does any of the top 3 chunks contain the required phrase?
4. Add the heading-path prefix to each chunk and re-run.
5. Print a table: chunk size, with/without prefix, hit@3, number of chunks.

### Done when

- [ ] You have a table of hit@3 by chunk size.
- [ ] You can show the effect of the heading prefix on at least one failing question.
- [ ] You can explain why your best size is best for this corpus.
- [ ] Your chunks carry `source` and `section` metadata.

### Stretch

Implement parent-child retrieval (search 128-token children, return the 1024-token parent) and compare hit@3 and prompt size.
