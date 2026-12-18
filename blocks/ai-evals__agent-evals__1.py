def score_run(case: AgentCase, trace: list[dict], final_state: dict, answer: str) -> dict:
    called = [(t["name"], t["args"]) for t in trace]
    required_ok = all(
        any(n == r["name"] and all(a.get(k) == v for k, v in r["args"].items()) for n, a in called)
        for r in case.required_tool_calls
    )
    forbidden_hit = any(t["name"] in case.forbidden_tools for t in trace)
    repeated = len(called) != len({(n, str(sorted(a.items()))) for n, a in called})
    return {
        "success": final_state == case.expected_final_state,   # outcome, the main metric
        "required_calls": required_ok,
        "no_forbidden": not forbidden_hit,
        "within_steps": len(trace) <= case.max_steps,
        "no_repeats": not repeated,
    }
