def test_reads_api_key(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "test")
    assert load_settings().api_key == "test"
