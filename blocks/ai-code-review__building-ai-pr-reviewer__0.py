import hashlib, hmac, os
from fastapi import FastAPI, Header, HTTPException, Request, BackgroundTasks

app = FastAPI()
SECRET = os.environ["GITHUB_WEBHOOK_SECRET"].encode()

def valid_signature(body: bytes, header: str | None) -> bool:
    if not header or not header.startswith("sha256="):
        return False
    expected = "sha256=" + hmac.new(SECRET, body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, header)

@app.post("/webhook", status_code=202)
async def webhook(
    request: Request,
    tasks: BackgroundTasks,
    x_hub_signature_256: str | None = Header(default=None),
    x_github_event: str = Header(default=""),
    x_github_delivery: str = Header(default=""),
):
    body = await request.body()
    if not valid_signature(body, x_hub_signature_256):
        raise HTTPException(401, "bad signature")
    if x_github_event != "pull_request":
        return {"ignored": x_github_event}
    payload = await request.json()
    if payload["action"] not in {"opened", "synchronize", "reopened", "ready_for_review"}:
        return {"ignored": payload["action"]}
    pr = payload["pull_request"]
    if pr.get("draft"):
        return {"ignored": "draft"}
    tasks.add_task(review_pr, payload["repository"]["full_name"],
                   pr["number"], pr["head"]["sha"],
                   payload["installation"]["id"])
    return {"queued": True}
