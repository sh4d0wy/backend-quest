import anthropic

client = anthropic.Anthropic()
BIG_DOC = open("handbook.txt").read()        # same text on every request

def ask(question: str):
    resp = client.messages.create(
        model="claude-sonnet-5-5",
        max_tokens=1024,
        cache_control={"type": "ephemeral"},            # auto-cache the last cacheable block
        system=f"Answer from this handbook only.\n\n{BIG_DOC}",
        messages=[{"role": "user", "content": question}],   # volatile part last
    )
    u = resp.usage
    print("write:", u.cache_creation_input_tokens,
          "read:", u.cache_read_input_tokens,
          "uncached:", u.input_tokens)
    return resp

ask("What is the refund window?")     # first call: cache write
ask("Who approves travel?")           # second call: cache read
