async def test_review_parses_output(fake_llm):
    review = await run_review(fake_llm, diff="...")
    assert review.severity == "info"
    assert "diff" in fake_llm.calls[0]
