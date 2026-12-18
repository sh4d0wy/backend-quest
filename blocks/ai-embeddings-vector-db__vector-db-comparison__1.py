# pip install qdrant-client
from qdrant_client import QdrantClient
from qdrant_client.models import (Distance, VectorParams, PointStruct,
                                  Filter, FieldCondition, MatchValue)

qc = QdrantClient(":memory:")                       # or QdrantClient(url="http://localhost:6333")
qc.create_collection("docs", vectors_config=VectorParams(size=3, distance=Distance.COSINE))
qc.upsert("docs", points=[
    PointStruct(id=1, vector=[0.1, 0.9, 0.0], payload={"tenant": "acme", "body": "refund policy"}),
    PointStruct(id=2, vector=[0.9, 0.1, 0.0], payload={"tenant": "globex", "body": "shipping times"}),
])
hits = qc.query_points(
    "docs", query=[0.1, 0.8, 0.1], limit=3,
    query_filter=Filter(must=[FieldCondition(key="tenant", match=MatchValue(value="acme"))]),
).points
