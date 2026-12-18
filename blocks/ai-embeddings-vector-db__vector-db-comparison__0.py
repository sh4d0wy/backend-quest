# pip install "psycopg[binary]" pgvector numpy
import numpy as np, psycopg
from pgvector.psycopg import register_vector

conn = psycopg.connect("postgresql://postgres:postgres@localhost:5432/postgres", autocommit=True)
conn.execute("CREATE EXTENSION IF NOT EXISTS vector")
register_vector(conn)
conn.execute("CREATE TABLE IF NOT EXISTS docs (id bigserial PRIMARY KEY, tenant text, body text, embedding vector(3))")
conn.execute("INSERT INTO docs (tenant, body, embedding) VALUES (%s, %s, %s)",
             ("acme", "refund policy", np.array([0.1, 0.9, 0.0])))
rows = conn.execute(
    "SELECT id, body FROM docs WHERE tenant = %s ORDER BY embedding <=> %s LIMIT 5",
    ("acme", np.array([0.1, 0.8, 0.1])),
).fetchall()
