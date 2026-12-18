def weights_gb(params_billion: float, bits: int) -> float:
    return params_billion * bits / 8          # 1B params at 8 bits ~ 1 GB

def kv_cache_gb(layers, kv_heads, head_dim, ctx_tokens, seqs, bytes_per=2):
    # 2 = keys and values
    return 2 * layers * kv_heads * head_dim * ctx_tokens * seqs * bytes_per / 1e9

print(weights_gb(7, 16), "GB at fp16;", weights_gb(7, 4), "GB at 4-bit")   # 14.0 vs 3.5
