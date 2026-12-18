async def post_review(client, token, repo, number, head_sha, summary, findings):
    comments = [
        {"path": f.path, "line": f.line, "side": "RIGHT",
         "body": f"**{f.severity}** ({f.category}): {f.message}"}
        for f in findings
    ]
    r = await client.post(
        f"{GH}/repos/{repo}/pulls/{number}/reviews",
        headers={"Authorization": f"Bearer {token}",
                 "Accept": "application/vnd.github+json"},
        json={"commit_id": head_sha, "body": summary,
              "event": "COMMENT", "comments": comments})
    r.raise_for_status()
