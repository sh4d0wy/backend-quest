# worker.py
from arq import create_pool
from arq.connections import RedisSettings

async def ingest_document(ctx, doc_id: str):
    # parse, chunk, embed, upsert to vector DB; must be idempotent
    ...

class WorkerSettings:
    functions = [ingest_document]
    redis_settings = RedisSettings()
    max_tries = 5
