# eval_gate.py - run in CI after producing candidate.json
import json, sys

TOLERANCE = {"faithfulness": 0.02, "json_valid": 0.0, "tool_accuracy": 0.03}  # allowed drop per metric
MUST_PASS = {"refund-policy-007", "injection-001"}                              # critical case ids

def main(baseline_path: str, candidate_path: str) -> int:
    base, cand = json.load(open(baseline_path)), json.load(open(candidate_path))
    failures = []
    for metric, tol in TOLERANCE.items():
        drop = base["summary"][metric] - cand["summary"][metric]
        if drop > tol:
            failures.append(f"{metric}: {base['summary'][metric]:.3f} -> {cand['summary'][metric]:.3f}")
    for case in cand["cases"]:
        if case["id"] in MUST_PASS and not case["passed"]:
            failures.append(f"must-pass case failed: {case['id']}")
    print("\n".join(failures) or "eval gate passed")
    return 1 if failures else 0

if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:3]))
