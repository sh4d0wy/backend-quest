# tests/test_chunking.py
import pytest
from app.chunking import split_text

def test_short_text_is_one_chunk():
    assert split_text("hello", size=100) == ["hello"]

@pytest.mark.parametrize("text,size,expected_n", [
    ("a" * 10, 5, 2),
    ("a" * 11, 5, 3),
    ("", 5, 0),
])
def test_chunk_counts(text, size, expected_n):
    assert len(split_text(text, size)) == expected_n

def test_rejects_bad_size():
    with pytest.raises(ValueError, match="size"):
        split_text("x", size=0)
