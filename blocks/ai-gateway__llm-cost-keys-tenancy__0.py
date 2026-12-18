from dataclasses import dataclass

@dataclass(frozen=True)
class Price:                      # dollars per 1M tokens, copied from the provider's pricing page
    input: float
    output: float
    cached_input: float | None = None

PRICES = {"chat-default": Price(input=1.00, output=4.00, cached_input=0.10)}  # illustrative numbers

def cost_usd(model: str, input_tokens: int, output_tokens: int, cached_tokens: int = 0) -> float:
    p = PRICES[model]
    fresh = input_tokens - cached_tokens
    cached_rate = p.cached_input if p.cached_input is not None else p.input
    return (fresh * p.input + cached_tokens * cached_rate + output_tokens * p.output) / 1_000_000
