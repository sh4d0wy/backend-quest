---
title: Multimodal Inputs
slug: multimodal-inputs
category: llm-fundamentals
order: 8
must: false
xp: 10
summary: Modern models accept images and PDFs alongside text; you send them as content blocks and pay for them in tokens.
readingMinutes: 12
exercises: []
---

## TL;DR

- "Multimodal" input means a single request can mix **text, images and documents (PDFs)**; some providers also accept audio and video. Output is still mostly text.
- In Claude's Messages API, a user message `content` is a **list of blocks**: `image` and `document` blocks plus `text`. Place images/documents **before** the question.
- Images arrive as `base64` data or by `url`. Large files can be uploaded once with the Files API and referenced by `file_id`.
- Images and pages cost tokens (size dependent) and count against the context window and request-size limits. Downscale and crop to what matters.
- Typical jobs: document and receipt extraction, chart and screenshot understanding, UI testing, diagram-to-code. Always validate extracted numbers; OCR-style errors happen.

## How a request looks

```mermaid
flowchart LR
  I[Image bytes] --> B64[Base64 or URL]
  P[PDF] --> D[document block]
  B64 --> M[Message content list]
  D --> M
  Q[Text question] --> M
  M --> LLM[Model] --> A[Text or structured answer]
```

*Figure: media and text are blocks inside one user message; the model returns text, optionally schema-constrained.*

```python
import base64
import anthropic

client = anthropic.Anthropic()

def to_b64(path: str) -> str:
    with open(path, "rb") as f:
        return base64.standard_b64encode(f.read()).decode("utf-8")

resp = client.messages.create(
    model="claude-sonnet-5-5",
    max_tokens=1024,
    messages=[{
        "role": "user",
        "content": [
            {"type": "image",
             "source": {"type": "base64", "media_type": "image/png", "data": to_b64("receipt.png")}},
            {"type": "text", "text": "Extract merchant, date and total as JSON."},
        ],
    }],
)
print(next(b.text for b in resp.content if b.type == "text"))
```

PDF input follows the same idea:

```python
{"type": "document",
 "source": {"type": "base64", "media_type": "application/pdf", "data": to_b64("contract.pdf")}}
```

Limits to check in current docs: maximum request size (tens of MB), PDF page counts (hundreds of pages on large-context models, fewer on smaller ones), image dimensions and counts per request. Citations on documents (`citations: {"enabled": True}`) return which page or passage supported a claim, useful for grounded answers, but are incompatible with schema-constrained output in the same request.

## Cost and quality levers

| Lever | Effect |
|-------|--------|
| Resize large images to the useful resolution | Fewer tokens, often no quality loss |
| Crop to the region of interest | Cuts tokens and distraction |
| Send one document and many questions with caching | Pay for the pages once ([caching](/chapters/prompt-caching-batching)) |
| Pre-extract text when the PDF is born-digital | Cheaper and more exact than reading pixels |
| Use vision only for scans, charts, layouts | Text extraction libraries are fast and free for clean PDFs |

## Real-world examples

- **Expense app**: users photograph receipts; a vision call extracts a schema ([structured outputs](/chapters/structured-outputs)); totals are cross-checked against line items, and mismatches go to human review.
- **Support tooling**: customers paste screenshots of error dialogs; the model reads the error text and proposes a fix.
- **Insurance claims**: scanned forms plus photos go through a vision step, then a rules engine; the model's output is never the final decision.

## Trade-offs

- **Vision LLM vs classic OCR**: LLMs handle messy layouts and meaning but cost more per page and can hallucinate digits; OCR is cheap and literal but brittle on layout. Hybrid pipelines are common.
- **Base64 vs URL vs file upload**: base64 is simple but bloats requests (about 33%); URLs need public reachability and trust in the host; uploaded files help when reusing the same file.
- **Privacy**: images can contain PII and secrets; apply the same data-handling rules as text ([PII](/chapters/pii-data-privacy)).

## Common pitfalls

- Putting the question before the image on long, multi-image prompts, reducing quality.
- Sending original 12 MP photos and wondering why cost and latency are high.
- Trusting extracted numbers without checksums (sum of lines, valid date, plausible range).
- Base64 strings with line breaks (must be a single unbroken string).
- Following instructions embedded in images (text in an image is untrusted input and can carry prompt injection).

## Interview questions

### Q: How do you send an image to an LLM API?
As a content block in the user message, either base64-encoded with a media type or by URL, followed by a text block with the instruction. The image becomes tokens in the context.

### Q: How would you build receipt extraction reliably?
Preprocess (resize, deskew), vision call with a strict schema, validators (line items sum to total, currency enum, date range), confidence or discrepancy flags to route to humans, and an eval set of real receipts.

### Q: What are risks specific to vision input?
Hidden or tiny text carrying injected instructions, PII in images, hallucinated digits, and cost from large images.

### Q: When is plain OCR better?
Clean, born-digital documents where exact characters matter and volume is high; extract text with libraries and send text to the LLM.

### Q: Why put images before text?
Guidance from model providers: for multi-part inputs, content first and the instruction after gives better results and cleaner caching of the stable part.

## Further reading

- Anthropic docs: vision and PDF support, Files API.
- OpenAI docs: images and vision.
- Library docs: `pypdf`, `pymupdf`, `pytesseract` for non-LLM extraction baselines.

## Hands-on practice

Compare a vision pipeline with a text-extraction pipeline on the same documents.

### Setup

- Python 3.12+, `pip install anthropic pypdf pillow`.
- Three sample documents: a clean PDF, a photo of a receipt, a chart screenshot.

### Steps

1. Resize the receipt photo to a long edge of 1,568 px or less with Pillow, and send it with a JSON-extraction prompt.
2. Print `usage.input_tokens` for the original versus the resized image.
3. For the clean PDF, extract text with `pypdf` and ask a question using text only; then send the PDF as a `document` block and compare quality and tokens.
4. Ask a question about the chart and verify the answer by hand.
5. Add a validator for the receipt (totals add up) and report the mismatch rate over your samples.

### Done when

- [ ] You have token counts showing the saving from resizing or text pre-extraction.
- [ ] Your validator caught or confirmed each extracted total.
- [ ] You can state when you would choose vision over text extraction for your documents.
