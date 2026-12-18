import json, random

def split(path: str, seed=7, test_frac=0.15):
    rows = [json.loads(l) for l in open(path)]
    random.Random(seed).shuffle(rows)
    n = int(len(rows) * test_frac)
    return rows[n:], rows[:n]        # train, held-out test; never tune on the test split

def baseline_vs_tuned(test_rows, call_base, call_tuned, metric):
    b = sum(metric(r, call_base(r)) for r in test_rows) / len(test_rows)
    t = sum(metric(r, call_tuned(r)) for r in test_rows) / len(test_rows)
    return {"base_prompted": b, "tuned": t}
