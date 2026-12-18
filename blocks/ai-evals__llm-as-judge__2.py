def judge_report(human: list[bool], model: list[bool]):
    """True = pass. Reports precision/recall for catching FAILS, the class that matters."""
    tp = sum((not h) and (not m) for h, m in zip(human, model))   # judge caught a real fail
    fp = sum(h and (not m) for h, m in zip(human, model))         # judge flagged a good answer
    fn = sum((not h) and m for h, m in zip(human, model))         # judge missed a real fail
    return {"fail_precision": tp / (tp + fp or 1), "fail_recall": tp / (tp + fn or 1)}
