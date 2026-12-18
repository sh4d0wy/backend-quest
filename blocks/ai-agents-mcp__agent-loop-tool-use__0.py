import os
import anthropic

client = anthropic.Anthropic()                 # reads ANTHROPIC_API_KEY
MODEL = os.environ["MODEL"]                    # set to a current model id from the provider docs

TOOLS = [{
    "name": "get_order_status",
    "description": "Look up the status of an order by its numeric id. Returns JSON.",
    "input_schema": {
        "type": "object",
        "properties": {"order_id": {"type": "integer", "description": "e.g. 10234"}},
        "required": ["order_id"],
    },
}]

def get_order_status(order_id: int) -> dict:
    return {"order_id": order_id, "status": "shipped"}   # stand-in for a DB call

HANDLERS = {"get_order_status": get_order_status}

def run_agent(user_text: str, max_steps: int = 8) -> str:
    messages = [{"role": "user", "content": user_text}]
    for _ in range(max_steps):
        resp = client.messages.create(
            model=MODEL, max_tokens=1024, tools=TOOLS, messages=messages,
        )
        messages.append({"role": "assistant", "content": resp.content})
        if resp.stop_reason != "tool_use":
            return "".join(b.text for b in resp.content if b.type == "text")

        results = []
        for block in resp.content:
            if block.type != "tool_use":
                continue
            try:
                out = HANDLERS[block.name](**block.input)
                results.append({"type": "tool_result", "tool_use_id": block.id, "content": str(out)})
            except Exception as e:                       # tell the model, do not crash the loop
                results.append({"type": "tool_result", "tool_use_id": block.id,
                                "content": f"Error: {e}", "is_error": True})
        messages.append({"role": "user", "content": results})
    return "Stopped: step limit reached."
