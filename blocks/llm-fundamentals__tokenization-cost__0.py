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
