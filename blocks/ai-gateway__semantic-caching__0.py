import time
import numpy as np

class SemanticCache:
    def __init__(self, embed, threshold=0.92, ttl_s=3600):
        self.embed, self.threshold, self.ttl_s = embed, threshold, ttl_s
        self.items = []  # (scope, vector, answer, expires_at)

    def get(self, scope: str, prompt: str):
        q = self.embed(prompt)                       # returns a unit-normalized np.ndarray
        now, best, best_sim = time.time(), None, -1.0
        for s, vec, answer, exp in self.items:
            if s != scope or exp < now:              # scope MUST match: tenant, model, prompt version
                continue
            sim = float(np.dot(q, vec))              # cosine similarity for unit vectors
            if sim > best_sim:
                best, best_sim = answer, sim
        return best if best_sim >= self.threshold else None

    def put(self, scope: str, prompt: str, answer: str):
        self.items.append((scope, self.embed(prompt), answer, time.time() + self.ttl_s))
