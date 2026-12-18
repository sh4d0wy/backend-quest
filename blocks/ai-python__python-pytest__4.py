import httpx

def test_client_parses_error():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, json={"error": "rate limited"}, headers={"retry-after": "1"})
    client = httpx.Client(transport=httpx.MockTransport(handler))
    ...
