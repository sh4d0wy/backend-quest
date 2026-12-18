# pip install openai   (shown for the embeddings call only; Anthropic has no embedding endpoint)
from openai import OpenAI

oai = OpenAI()
resp = oai.embeddings.create(
    model="text-embedding-3-small",
    input=["first text", "second text"],
    dimensions=512,                    # text-embedding-3 models allow shortening the vector
)
vectors = [d.embedding for d in resp.data]
