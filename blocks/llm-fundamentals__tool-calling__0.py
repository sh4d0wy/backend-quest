import json
import anthropic

client = anthropic.Anthropic()

TOOLS = [{
    "name": "get_order",
    "description": "Look up an order by ID. Returns status and ETA. Use when the user asks about an order.",
    "strict": True,
    "input_schema": {
        "type": "object",
        "properties": {"order_id": {"type": "integer", "description": "Numeric order ID"}},
        "required": ["order_id"],
        "additionalProperties": False,
    },
}]

def get_order(order_id: int) -> dict:
    return {"order_id": order_id, "status": "shipped", "eta_days": 2}

IMPL = {"get_order": get_order}

def run(user_text: str, max_turns: int = 6) -> str:
    messages = [{"role": "user", "content": user_text}]
    for _ in range(max_turns):                         # hard cap: never loop forever
        resp = client.messages.create(
            model="claude-sonnet-5-5", max_tokens=2048, tools=TOOLS, messages=messages,
        )
        messages.append({"role": "assistant", "content": resp.content})
        if resp.stop_reason != "tool_use":
            return "".join(b.text for b in resp.content if b.type == "text")

        results = []
        for block in resp.content:                     # may contain several parallel calls
            if block.type != "tool_use":
                continue
            try:
                out = IMPL[block.name](**block.input)  # validate + authorize in real code
                results.append({"type": "tool_result", "tool_use_id": block.id,
                                "content": json.dumps(out)})
            except Exception as e:
                results.append({"type": "tool_result", "tool_use_id": block.id,
                                "content": f"error: {e}", "is_error": True})
        messages.append({"role": "user", "content": results})   # ALL results in ONE message
    raise RuntimeError("tool loop exceeded max_turns")

print(run("Where is order 42?"))
