import os
from litellm import Router

model_list = [
    {   # two deployments share the alias "chat-default": load balanced
        "model_name": "chat-default",
        "litellm_params": {"model": "openai/<model-id>", "api_key": os.environ["OPENAI_API_KEY"]},
    },
    {
        "model_name": "chat-default",
        "litellm_params": {
            "model": "azure/<deployment-name>",
            "api_key": os.environ["AZURE_API_KEY"],
            "api_base": os.environ["AZURE_API_BASE"],
            "api_version": os.environ["AZURE_API_VERSION"],
        },
    },
    {   # a different alias used only as a fallback target
        "model_name": "chat-backup",
        "litellm_params": {"model": "anthropic/<model-id>", "api_key": os.environ["ANTHROPIC_API_KEY"]},
    },
]

router = Router(
    model_list=model_list,
    routing_strategy="simple-shuffle",       # default
    num_retries=2,                           # LiteLLM-level retries
    allowed_fails=3, cooldown_time=30,       # cool a deployment down after repeated failures
    fallbacks=[{"chat-default": ["chat-backup"]}],  # alias -> ordered list of fallback aliases
)

async def ask(prompt: str) -> str:
    resp = await router.acompletion(
        model="chat-default",
        messages=[{"role": "user", "content": prompt}],
        timeout=30,
    )
    return resp.choices[0].message.content
