from openai import OpenAI

client = OpenAI(base_url="http://localhost:8000/v1", api_key="local-key")
r = client.chat.completions.create(
    model="Qwen/Qwen2.5-7B-Instruct",
    messages=[{"role": "user", "content": "Explain PagedAttention in one sentence."}],
    max_tokens=100,
)
print(r.choices[0].message.content)
