from openai import OpenAI

client = OpenAI()

def is_safe(text: str) -> tuple[bool, dict]:
    r = client.moderations.create(model="omni-moderation-latest", input=text)
    result = r.results[0]
    return (not result.flagged), result.category_scores.model_dump()
