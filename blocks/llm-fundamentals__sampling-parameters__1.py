import anthropic

client = anthropic.Anthropic()

resp = client.messages.create(
    model="claude-sonnet-5-5",
    max_tokens=512,
    output_config={"effort": "low"},     # no temperature here: it is not accepted on this model
    messages=[{"role": "user", "content": "Classify sentiment: 'Shipping was slow but support fixed it.'"}],
)
