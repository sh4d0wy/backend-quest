# pip install sentence-transformers numpy
import numpy as np
from sentence_transformers import SentenceTransformer

model = SentenceTransformer("all-MiniLM-L6-v2")      # 384 dimensions, runs on CPU

docs = [
    "Reset your password from the account settings page.",
    "Our refund policy lasts 30 days.",
    "The Colosseum is a landmark in Rome.",
]
D = model.encode(docs, normalize_embeddings=True)    # shape (3, 384), unit length
q = model.encode(["I forgot my login"], normalize_embeddings=True)[0]

scores = D @ q                                       # cosine, since normalized
for i in np.argsort(-scores):
    print(round(float(scores[i]), 3), docs[i])
