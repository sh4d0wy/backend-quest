from dataclasses import dataclass, field

@dataclass
class AgentCase:
    id: str
    user_goal: str
    initial_state: dict                       # seed the fake DB/environment
    expected_final_state: dict                # what the world should look like after
    required_tool_calls: list[dict] = field(default_factory=list)   # [{"name": "get_order", "args": {"id": "A1"}}]
    forbidden_tools: list[str] = field(default_factory=list)        # e.g. ["delete_account"]
    max_steps: int = 8
