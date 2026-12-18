def select(findings, *, max_comments=8, min_conf=0.7):
    rank = {"critical": 0, "major": 1, "minor": 2, "nit": 3}
    keep = [f for f in findings if f.confidence >= min_conf and f.severity != "nit"]
    keep.sort(key=lambda f: (rank[f.severity], -f.confidence))
    posted, overflow = keep[:max_comments], keep[max_comments:]
    return posted, overflow          # overflow goes into the summary as a short list
