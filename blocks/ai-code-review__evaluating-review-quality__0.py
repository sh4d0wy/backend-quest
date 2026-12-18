def matches(finding, label, *, window=3) -> bool:
    return (
        finding.path == label.path
        and label.line_start - window <= finding.line <= label.line_end + window
        and (finding.category == label.category or semantically_same(finding, label))
    )

def score(findings, labels):
    tp_labels = {i for i, l in enumerate(labels) if any(matches(f, l) for f in findings)}
    tp_findings = [f for f in findings if any(matches(f, l) for l in labels)]
    precision = len(tp_findings) / len(findings) if findings else 1.0
    recall = len(tp_labels) / len(labels) if labels else 1.0
    return precision, recall
