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
