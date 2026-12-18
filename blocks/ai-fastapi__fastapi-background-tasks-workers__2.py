# api.py: enqueue
from arq import create_pool
from arq.connections import RedisSettings

@app.post("/documents", status_code=202)
async def upload(doc_id: str):
    pool = await create_pool(RedisSettings())
    job = await pool.enqueue_job("ingest_document", doc_id)
    return {"job_id": job.job_id}
