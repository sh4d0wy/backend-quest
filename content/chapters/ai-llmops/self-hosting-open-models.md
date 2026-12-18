---
title: Open-Source Models & Self-Hosting (vLLM, Ollama)
slug: self-hosting-open-models
category: ai-llmops
order: 5
must: false
xp: 10
summary: Run open-weight models yourself with Ollama for local development and vLLM for production serving, and know when self-hosting beats an API on cost, privacy and control.
readingMinutes: 17
exercises: []
---

## TL;DR

- **Open-weight models** (Llama, Mistral, Qwen, Gemma, DeepSeek and others; licences vary, "open weights" is not always "open source") can run on your hardware. Reasons: data privacy, cost at sustained high volume, control, offline use, customisation.
- **Ollama**: easiest local runner (developer laptops, small servers). **vLLM**: high-throughput production inference engine for GPUs with an OpenAI-compatible server. Others: llama.cpp, TGI, SGLang, TensorRT-LLM.
- Both expose **OpenAI-compatible HTTP APIs**, so apps and [gateways](/chapters/llm-gateway-pattern) switch by changing `base_url`.
- GPU memory decides what runs: weights (parameters x bytes per parameter, so quantisation matters) plus the **KV cache** that grows with context length and concurrent requests.
- Self-hosting trades per-token fees for fixed GPU cost, ops work and usually lower peak quality than frontier APIs. It pays off at high, steady utilisation or strict data constraints.

## Why vLLM is fast

LLM serving is memory-bound. Two ideas made vLLM popular:

- **PagedAttention**: manage the KV cache in fixed-size blocks like OS virtual-memory pages, cutting fragmentation so more concurrent sequences fit.
- **Continuous batching**: add and remove requests from the running batch at every decoding step instead of waiting for a whole batch, keeping the GPU busy.

```mermaid
flowchart LR
    C1[Client A] --> LB[Gateway / load balancer]
    C2[Client B] --> LB
    LB --> V1[vLLM replica 1<br/>GPU]
    LB --> V2[vLLM replica 2<br/>GPU]
    V1 --> KV1[(KV cache<br/>paged blocks)]
    V2 --> KV2[(KV cache)]
    V1 --> M[(Model weights<br/>from disk / registry)]
    V2 --> M
```
*Figure: a gateway fans out to vLLM replicas; each replica holds weights plus a paged KV cache on its GPU.*

## Running vLLM

```bash
uv pip install vllm            # needs a supported GPU and matching CUDA/driver stack
vllm serve Qwen/Qwen2.5-7B-Instruct \
  --max-model-len 8192 \
  --gpu-memory-utilization 0.90 \
  --api-key "$VLLM_API_KEY"
# serves on http://localhost:8000 by default (change with --port)
```

Facts from the current vLLM docs: `vllm serve <model>` starts an OpenAI-compatible server (default port 8000) with `/v1/chat/completions`, `/v1/completions`, `/v1/embeddings` and `/v1/models` (also `/v1/responses` and audio endpoints for suitable models); `--max-model-len` caps context length (lower it to fit memory), `--gpu-memory-utilization` is the fraction of GPU memory used (default 0.9), `--tensor-parallel-size` splits a model across GPUs, and `--api-key` requires a bearer key (health endpoints are not authenticated). Flags and defaults change between releases, so check `vllm serve --help` for your version.

Using it from Python is just the OpenAI client:

```python
from openai import OpenAI

client = OpenAI(base_url="http://localhost:8000/v1", api_key="local-key")
r = client.chat.completions.create(
    model="Qwen/Qwen2.5-7B-Instruct",
    messages=[{"role": "user", "content": "Explain PagedAttention in one sentence."}],
    max_tokens=100,
)
print(r.choices[0].message.content)
```

## Running Ollama (local and small-scale)

```bash
ollama pull llama3.2           # downloads a quantised model
ollama run llama3.2            # interactive chat
# HTTP API on http://localhost:11434, including an OpenAI-compatible /v1 path
```

Ollama bundles model management (Modelfiles, quantised GGUF weights via llama.cpp), works on CPU or consumer GPUs and Apple silicon, and is ideal for development, demos and privacy-sensitive prototypes. It is not built for high-concurrency serving.

| | Ollama | vLLM |
|-|--------|------|
| Target | Dev laptops, small servers | Production GPU serving |
| Throughput under load | Modest | High (continuous batching, paged KV cache) |
| Hardware | CPU, Apple, consumer GPUs | Datacenter/consumer NVIDIA/AMD GPUs and others |
| Quantised formats | GGUF | AWQ, GPTQ, FP8 and more (check support) |
| Setup | One binary | Python/CUDA stack or container |
| Multi-GPU | Limited | Tensor/pipeline parallel |

## Sizing: will it fit?

```python
def weights_gb(params_billion: float, bits: int) -> float:
    return params_billion * bits / 8          # 1B params at 8 bits ~ 1 GB

def kv_cache_gb(layers, kv_heads, head_dim, ctx_tokens, seqs, bytes_per=2):
    # 2 = keys and values
    return 2 * layers * kv_heads * head_dim * ctx_tokens * seqs * bytes_per / 1e9

print(weights_gb(7, 16), "GB at fp16;", weights_gb(7, 4), "GB at 4-bit")   # 14.0 vs 3.5
```

Plan weights + KV cache + activations/overhead. Long contexts times many concurrent users make the KV cache the real limit. Quantisation (8-bit, 4-bit) shrinks weights with some quality loss; evaluate on your task.

## When to self-host

```mermaid
flowchart TD
    Q1{Data cannot leave<br/>your network?} -- yes --> SH[Self-host]
    Q1 -- no --> Q2{Sustained high volume,<br/>GPU utilisation > ~50%?}
    Q2 -- yes --> Q3{Open model quality<br/>passes your evals?}
    Q3 -- yes --> SH
    Q3 -- no --> API[Use API]
    Q2 -- no --> API
```
*Figure: privacy or steady high utilisation with acceptable quality justify self-hosting; otherwise pay per token.*

Break-even maths: GPU cost per hour divided by tokens per hour actually served. Idle GPUs cost the same as busy ones, so low or spiky traffic favours APIs; a gateway can combine both (self-hosted for bulk and sensitive traffic, API for peaks and hard queries).

## Production concerns

- **Autoscaling GPUs** is slow (model load takes minutes): keep warm replicas, scale on queue depth or concurrent requests ([Deployment, Scaling & Versioning](/chapters/llm-deployment-versioning)).
- **Observability**: vLLM exposes Prometheus-style metrics (queue length, KV cache usage, throughput); scrape them ([Logging & Monitoring Tools](/chapters/logging-monitoring-tools)).
- **Security**: put auth in front (`--api-key` or a gateway), never expose the port publicly, pin model revisions and verify weights from trusted sources; scan for unsafe pickle formats (prefer safetensors).
- **Licences**: read the model licence for commercial use, user-count limits and acceptable-use clauses.
- **Quality**: open models trail frontier APIs on hardest tasks; fine-tune or distil for narrow jobs ([Fine-tuning vs RAG vs Prompting](/chapters/finetune-vs-rag-vs-prompting)).
- **Structured output** is supported through guided/constrained decoding in engines like vLLM; verify the options for your version.

## Real-world examples

- Companies with regulated data (health, finance, defence) host Llama- or Mistral-class models on-prem behind a gateway.
- Startups use Ollama for local development and CI smoke tests, and an API or vLLM in production.
- High-volume embedding and classification jobs often run on self-hosted small models because per-token API fees dominate.

## Trade-offs

| Choice | Pro | Con |
|--------|-----|-----|
| API provider | Best models, zero ops, elastic | Per-token cost, data leaves, vendor limits |
| Self-host vLLM | Control, privacy, flat cost at scale | Ops, GPU procurement, slower upgrades |
| Ollama | Trivial setup | Not for heavy concurrency |
| Quantisation | Fits smaller GPUs | Quality loss, must evaluate |
| Bigger model | Quality | Memory, cost, latency |

## Common pitfalls

- Sizing only for weights and running out of memory when concurrent contexts grow.
- Exposing an unauthenticated inference port.
- Comparing cost at 100% utilisation that you will never reach.
- Using the wrong chat template: outputs degrade silently (use the model's template).
- Not pinning model and engine versions, then seeing behaviour change on redeploy.
- Skipping evals after quantisation.

## Interview questions

### Q: Why is vLLM faster than a naive serving loop?
Continuous batching keeps the GPU saturated by adding and finishing requests at each step, and PagedAttention manages the KV cache in blocks to avoid fragmentation and fit more sequences. Together they raise throughput under concurrent load.

### Q: How do you decide between self-hosting and an API?
Privacy constraints, sustained utilisation (break-even on GPU hours vs tokens), model quality on your evals, and ops capacity. Many teams run hybrid behind a gateway.

### Q: What limits how many users one GPU serves?
After weights, the KV cache: it scales with context length and number of concurrent sequences. Reduce context, quantise the cache or weights, add GPUs or replicas.

### Q: Ollama vs vLLM?
Ollama for easy local and small deployments; vLLM for high-throughput, multi-user GPU serving with an OpenAI-compatible API.

## Further reading

- vLLM documentation (OpenAI-compatible server, engine arguments, metrics) and the PagedAttention paper.
- Ollama documentation and model library; llama.cpp project.
- Hugging Face model cards for licences and chat templates.
- Related chapters: [How LLMs Work](/chapters/how-llms-work), [LLM Gateway Pattern](/chapters/llm-gateway-pattern), [Caching & Cost Optimisation](/chapters/llm-cost-optimisation), [Docker & Containers](/chapters/docker-containers).

## Hands-on practice

Serve a small open model locally, call it with the OpenAI client, and measure throughput.

### Setup

Python 3.12+, `uv add openai httpx`. Easiest: install Ollama and `ollama pull llama3.2` (or any small model). If you have an NVIDIA GPU, install vLLM and use a 0.5B-3B model.

### Steps

1. Start Ollama (or `vllm serve <small-model> --max-model-len 4096`).
2. Call it through the OpenAI client with `base_url` changed (Ollama's compatible path is `http://localhost:11434/v1`; any non-empty API key).
3. Run the same 10 prompts against it and against your hosted API; compare answers and latency.
4. Fire 20 concurrent requests with `asyncio.gather` and record total time and tokens per second.
5. Compute with `weights_gb` whether a 13B model at 16-bit and at 4-bit would fit your GPU or RAM.
6. Put it behind your gateway or a simple FastAPI proxy that adds an API key check.

### Done when

- [ ] Your app talks to the local model by changing only `base_url` and model name.
- [ ] You have a table of latency and throughput for 1 vs 20 concurrent requests.
- [ ] You can explain from your numbers whether self-hosting would be cheaper at your expected volume.
- [ ] The local port is not reachable from outside your machine without a key.

### Stretch

- Scrape the engine's metrics endpoint with Prometheus and graph queue depth during the 20-request burst.
