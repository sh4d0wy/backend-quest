import json, statistics
from dataclasses import dataclass
from typing import Callable

@dataclass
class Case:
    id: str
    input: dict
    expected: dict

def load(path: str) -> list[Case]:
    with open(path) as f:
        return [Case(**json.loads(line)) for line in f]          # JSONL: one case per line

def score_contains(output: str, expected: dict) -> float:
    ok = all(s.lower() in output.lower() for s in expected.get("must_include", []))
    bad = any(s.lower() in output.lower() for s in expected.get("must_not_include", []))
    return 1.0 if ok and not bad else 0.0

def run_eval(task: Callable[[dict], str], cases: list[Case], scorers: dict[str, Callable]):
    rows = []
    for c in cases:
        out = task(c.input)                                      # call your prompt / RAG / agent
        rows.append({"id": c.id, "output": out,
                     **{name: fn(out, c.expected) for name, fn in scorers.items()}})
    summary = {name: statistics.mean(r[name] for r in rows) for name in scorers}
    return rows, summary

# rows, summary = run_eval(my_app, load("golden.jsonl"), {"contains": score_contains})
# print(summary)  # e.g. {"contains": 0.86}; also inspect the failing rows, not just the mean
