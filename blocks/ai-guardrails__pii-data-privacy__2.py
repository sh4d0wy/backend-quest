class Pseudonymizer:
    def __init__(self): self.fwd, self.rev = {}, {}
    def mask(self, entity: str, kind: str) -> str:
        if entity not in self.fwd:
            token = f"[{kind}_{len(self.fwd) + 1}]"
            self.fwd[entity], self.rev[token] = token, entity
        return self.fwd[entity]
    def restore(self, text: str) -> str:
        for token, entity in self.rev.items():
            text = text.replace(token, entity)
        return text
