import anthropic

client = anthropic.Anthropic()

for m in client.models.list():          # auto-paginates
    print(m.id, m.display_name)

info = client.models.retrieve("claude-sonnet-5-5")
print(info.max_input_tokens, info.max_tokens)   # context window and output cap
