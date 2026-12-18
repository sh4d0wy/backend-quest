# pip install hnswlib numpy
import numpy as np
import hnswlib

dim, n = 128, 50_000
rng = np.random.default_rng(0)
data = rng.standard_normal((n, dim)).astype("float32")

index = hnswlib.Index(space="cosine", dim=dim)
index.init_index(max_elements=n, ef_construction=200, M=16)
index.add_items(data, np.arange(n))
index.set_ef(64)                                       # query-time recall knob

queries = rng.standard_normal((100, dim)).astype("float32")
labels, dists = index.knn_query(queries, k=10)

# recall@10 against exact search
d = data / np.linalg.norm(data, axis=1, keepdims=True)
q = queries / np.linalg.norm(queries, axis=1, keepdims=True)
exact = np.argsort(-(q @ d.T), axis=1)[:, :10]
recall = np.mean([len(set(a) & set(b)) / 10 for a, b in zip(labels, exact)])
print("recall@10 =", round(float(recall), 3))
# random Gaussian vectors have no cluster structure, so recall here is far lower than on real embeddings; use your own data
