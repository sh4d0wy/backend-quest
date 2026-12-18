# pip install faiss-cpu numpy
import faiss, numpy as np

d, n = 128, 100_000
xb = np.random.default_rng(1).standard_normal((n, d)).astype("float32")
faiss.normalize_L2(xb)

nlist = 256
quantizer = faiss.IndexFlatIP(d)
index = faiss.IndexIVFFlat(quantizer, d, nlist, faiss.METRIC_INNER_PRODUCT)
index.train(xb)                 # k-means on the data (or a sample)
index.add(xb)
index.nprobe = 8                # lists to visit per query
D, I = index.search(xb[:5], 10)
