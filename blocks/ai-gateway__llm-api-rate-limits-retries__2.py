from anthropic import Anthropic
import anthropic

client = Anthropic(max_retries=4, timeout=30.0)   # defaults are small; tune per workload

try:
    msg = client.messages.create(
        model="<model-id>", max_tokens=512,
        messages=[{"role": "user", "content": "Hello"}],
    )
except anthropic.RateLimitError as e:
    print("429 after retries; retry-after:", e.response.headers.get("retry-after"))
except anthropic.APIStatusError as e:
    print("API error", e.status_code)
