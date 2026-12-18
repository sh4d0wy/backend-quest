PRICES = {  # USD per 1M tokens; illustrative, load real prices from config and version them
    "small": {"in": 0.15, "out": 0.60, "cached_in": 0.075},
    "large": {"in": 2.50, "out": 10.00, "cached_in": 1.25},
}

def cost(model: str, in_tok: int, out_tok: int, cached_in: int = 0) -> float:
    p = PRICES[model]
    return ((in_tok - cached_in) * p["in"] + cached_in * p["cached_in"] + out_tok * p["out"]) / 1_000_000
