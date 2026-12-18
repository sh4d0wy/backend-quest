from collections.abc import Sequence, Callable
from typing import Literal, TypedDict, Protocol

def top_k(scores: dict[str, float], k: int = 3) -> list[str]:
    return sorted(scores, key=scores.get, reverse=True)[:k]

Role = Literal["system", "user", "assistant"]          # a closed set of strings
type Messages = list[dict[str, str]]                   # 3.12 `type` alias statement

def first[T](items: Sequence[T]) -> T | None:           # 3.12 generic syntax, `X | None`
    return items[0] if items else None

class Embedder(Protocol):                              # structural typing: any class with this method fits
    def embed(self, texts: list[str]) -> list[list[float]]: ...
