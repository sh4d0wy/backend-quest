from dataclasses import dataclass, field

@dataclass(frozen=True, slots=True)
class Chunk:
    id: str
    text: str
    metadata: dict[str, str] = field(default_factory=dict)  # never use a bare {} default
