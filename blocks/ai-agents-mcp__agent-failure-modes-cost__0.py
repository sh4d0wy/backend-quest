import time
from dataclasses import dataclass, field

@dataclass
class Budget:
    max_steps: int = 10
    max_tokens: int = 60_000
    max_seconds: float = 120.0
    max_usd: float = 0.50
    max_calls_per_tool: int = 5
    started: float = field(default_factory=time.monotonic)
    steps: int = 0
    tokens: int = 0
    usd: float = 0.0
    tool_calls: dict[str, int] = field(default_factory=dict)
    seen: dict[tuple[str, str], int] = field(default_factory=dict)

    def charge(self, input_tokens: int, output_tokens: int, usd_per_mtok_in: float, usd_per_mtok_out: float) -> None:
        self.steps += 1
        self.tokens += input_tokens + output_tokens
        self.usd += input_tokens / 1e6 * usd_per_mtok_in + output_tokens / 1e6 * usd_per_mtok_out

    def check_tool(self, name: str, args_json: str) -> str | None:
        """Return a reason to refuse this tool call, or None to allow it."""
        self.tool_calls[name] = self.tool_calls.get(name, 0) + 1
        key = (name, args_json)
        self.seen[key] = self.seen.get(key, 0) + 1
        if self.tool_calls[name] > self.max_calls_per_tool:
            return f"tool {name} call limit reached"
        if self.seen[key] >= 3:
            return "identical call repeated 3 times"
        return None

    def exhausted(self) -> str | None:
        if self.steps >= self.max_steps: return "max steps"
        if self.tokens >= self.max_tokens: return "max tokens"
        if self.usd >= self.max_usd: return "max cost"
        if time.monotonic() - self.started >= self.max_seconds: return "timeout"
        return None
