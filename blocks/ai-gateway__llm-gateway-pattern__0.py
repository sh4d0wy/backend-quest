from openai import OpenAI

client = OpenAI(
    base_url="http://llm-gateway.internal:4000",  # the gateway, not api.openai.com
    api_key="sk-virtual-key-for-this-team",         # a gateway-issued virtual key
)

resp = client.chat.completions.create(
    model="chat-default",   # a gateway alias, mapped to a real model in gateway config
    messages=[{"role": "user", "content": "Summarize: ..."}],
)
print(resp.choices[0].message.content)
print(resp.usage)  # prompt_tokens / completion_tokens
