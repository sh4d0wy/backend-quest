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
