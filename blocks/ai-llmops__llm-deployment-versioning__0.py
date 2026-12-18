from dataclasses import dataclass
from string import Template

@dataclass(frozen=True)
class PromptVersion:
    name: str
    version: int
    template: str
    model: str            # pinned snapshot id
    temperature: float = 0.2

    def render(self, **vars) -> str:
        return Template(self.template).substitute(**vars)   # fails loudly on a missing variable

REGISTRY = {
    ("summarise", 3): PromptVersion("summarise", 3, "Summarise for $audience:\n$text",
                                    model="gpt-4o-mini-2024-07-18"),
}

def get_prompt(name: str, user_id: str, flags) -> PromptVersion:
    v = flags.variant(name, user_id)       # e.g. 3 for 95% of users, 4 for 5%
    return REGISTRY[(name, v)]
