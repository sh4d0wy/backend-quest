from langfuse.openai import openai   # instead of `import openai`

resp = openai.chat.completions.create(
    model="gpt-4o-mini",
    messages=[{"role": "user", "content": "Summarise RAG in one line."}],
    name="summarise",                 # shown on the generation
    metadata={"feature": "docs-chat"},
)
