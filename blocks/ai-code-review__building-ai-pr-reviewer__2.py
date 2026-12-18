GH = "https://api.github.com"

async def fetch_diff(client, token, repo, number) -> str:
    r = await client.get(f"{GH}/repos/{repo}/pulls/{number}",
        headers={"Authorization": f"Bearer {token}",
                 "Accept": "application/vnd.github.v3.diff"})
    r.raise_for_status()
    return r.text
