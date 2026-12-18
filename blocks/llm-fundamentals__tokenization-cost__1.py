def cost_usd(inp: int, out: int, in_price: float, out_price: float) -> float:
    return inp / 1e6 * in_price + out / 1e6 * out_price

# 100k requests/day, 3,000 input + 400 output tokens each, mid-tier
daily = 100_000 * cost_usd(3_000, 400, 2.00, 10.00)
print(f"${daily:,.0f}/day")   # 100k * (0.006 + 0.004) = $1,000/day
