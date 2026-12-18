import litellm

# Same call shape for any provider; the provider prefix is part of the model string.
resp = litellm.completion(
    model="anthropic/<model-id>",
    messages=[{"role": "user", "content": "Hello"}],
)
