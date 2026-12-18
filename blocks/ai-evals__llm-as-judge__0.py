import json
from pydantic import BaseModel, Field, ValidationError

JUDGE_PROMPT = """You are grading an answer from a customer-support assistant.

Question: {question}
Policy excerpt (ground truth): {policy}
Assistant answer: {answer}

Criterion: FAITHFULNESS. The answer must not state anything that contradicts or goes beyond the policy excerpt.
- pass: every factual claim is supported by the policy excerpt.
- fail: at least one claim is unsupported or contradicts the policy.

First write 1-3 sentences of reasoning, then output JSON on the last line:
{{"verdict": "pass" | "fail", "reason": "<short>"}}"""

class Verdict(BaseModel):
    verdict: str = Field(pattern="^(pass|fail)$")
    reason: str

def judge(call_llm, **case) -> Verdict | None:
    text = call_llm(JUDGE_PROMPT.format(**case), temperature=0)
    last = text.strip().splitlines()[-1]
    try:
        return Verdict.model_validate(json.loads(last))
    except (json.JSONDecodeError, ValidationError):
        return None            # count and monitor unparsable verdicts; do not silently treat as pass
