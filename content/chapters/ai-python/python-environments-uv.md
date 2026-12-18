---
title: Python Environments & Packaging (uv, venv)
slug: python-environments-uv
category: ai-python
order: 1
must: true
xp: 20
summary: "Isolate each project's Python and dependencies, and make installs reproducible with pyproject.toml and a lockfile."
readingMinutes: 20
exercises: []
---

## TL;DR

- Every Python project gets its **own virtual environment** (`.venv`), so dependency versions never collide across projects or with the OS Python.
- `pyproject.toml` declares what you depend on; a **lockfile** (`uv.lock`) records the exact resolved versions so every machine and CI run installs the same thing.
- **uv** (from Astral) replaces `pip` + `venv` + `pip-tools` + `pyenv` with one fast tool: `uv init`, `uv add`, `uv run`, `uv sync`.
- AI projects are dependency-heavy (PyTorch, numpy, SDKs that ship breaking changes monthly), so reproducibility is a production concern, not a nicety.

## Why environments exist

Python installs packages into a single site-packages directory per interpreter. Two apps that need `pydantic 1.x` and `pydantic 2.x` cannot share it. A **virtual environment** is a directory with its own `python` executable (a symlink or copy) and its own `site-packages`, selected by activating it or by calling `.venv/bin/python` directly.

```mermaid
flowchart LR
  A[System Python 3.12] --> B[".venv of project A<br/>fastapi 0.135, pydantic 2.x"]
  A --> C[".venv of project B<br/>langchain old, pydantic 1.x"]
  B --> D[project A code]
  C --> E[project B code]
```
*Figure: one interpreter, many isolated environments, each with its own dependency set.*

### The classic way (stdlib only)

```bash
python3.12 -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
python -m pip install "fastapi>=0.135" httpx
pip freeze > requirements.txt      # pins everything, including transitive deps
```

Weaknesses: `pip freeze` mixes direct and transitive dependencies, there is no separation of dev and prod dependencies, no hash checking by default, and the Python version itself is whatever happens to be installed.

## uv: the modern workflow

`uv` is a single Rust binary. Commands verified against the uv project guide:

```bash
uv init my-service        # creates pyproject.toml, .python-version, README.md, .gitignore, git repo
cd my-service
uv add fastapi httpx      # edits pyproject.toml, updates uv.lock, syncs .venv
uv add --dev pytest       # development-only dependency group
uv run python main.py     # runs inside the project env (creates .venv on first use)
uv run pytest
uv sync                   # make .venv match uv.lock exactly (use in CI/Docker)
uv lock --upgrade-package httpx   # bump one package in the lockfile
```

Key files:

| File | Purpose | Commit it? |
|------|---------|-----------|
| `pyproject.toml` | Metadata and **declared** (loose) dependencies | yes |
| `uv.lock` | Exact resolved versions for all platforms | yes |
| `.python-version` | Default interpreter version for the project | yes |
| `.venv/` | The environment itself, disposable | no |

```toml
# pyproject.toml
[project]
name = "my-service"
version = "0.1.0"
requires-python = ">=3.12"
dependencies = ["fastapi>=0.135", "httpx>=0.28"]

[dependency-groups]
dev = ["pytest>=8"]
```

`uv run` never needs you to activate anything, which also removes the classic bug "I ran it with the wrong Python".

### Reproducible Docker builds

```dockerfile
FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev        # install deps first: this layer caches
COPY . .
CMD ["uv", "run", "--no-dev", "fastapi", "run", "app/main.py"]
```

`--frozen` installs from the lockfile without re-resolving. Copying only the manifests first means code edits do not invalidate the dependency layer.

## Real-world examples

- An eval pipeline breaks in CI because an LLM SDK released a minor version that renamed a field. With a committed `uv.lock`, CI installs the version you tested, and upgrades are a deliberate PR.
- A team with PyTorch plus a CPU-only inference service uses separate dependency groups so the API image does not carry 2 GB of training libraries.
- Notebook experiments live in their own env; production code imports only what `pyproject.toml` declares, which prevents "works on my notebook" imports of undeclared packages.

## Trade-offs

- **uv vs pip+venv**: uv is much faster and gives lockfiles, but it is another tool to install; pip is everywhere. Both read `pyproject.toml`.
- **uv vs Poetry/PDM**: similar goals; uv is faster and also manages Python versions. Poetry has a larger plugin history.
- **uv vs conda**: conda also manages non-Python binaries (CUDA, system libs). For GPU-heavy local work conda or Docker images may still be easier; for API services uv is simpler.
- **Loose vs pinned**: libraries should declare loose ranges (`>=`); applications should lock. Locking an app protects you, locking a library hurts its users.

## Common pitfalls

- Committing `.venv/`; or not committing `uv.lock` and getting different versions per machine.
- Running `pip install` globally (or with `sudo`) and polluting the system interpreter.
- Using `uv pip install` ad hoc, which changes the env without updating `pyproject.toml`; prefer `uv add`.
- Forgetting `requires-python`, so the code silently runs on an older interpreter lacking syntax you use (`X | None`, `match`).
- Leaking secrets: `.env` files belong in `.gitignore`, never in the image.

## Interview questions

### Q: Why use a virtual environment at all?
Dependency isolation: different projects need conflicting versions, and installing into the system Python can break OS tools. A venv gives each project its own interpreter and site-packages, so installs are reproducible and disposable.

### Q: Difference between `pyproject.toml` and a lockfile?
`pyproject.toml` states intent (ranges like `fastapi>=0.135`). The lockfile states the resolved result (exact versions of every transitive dependency, with hashes). You edit the first; the tool generates the second. Applications commit both.

### Q: How do you make a Python Docker image build fast and reproducible?
Copy manifests and lockfile first, run `uv sync --frozen`, then copy source. Use a slim base, pin the Python minor version, and exclude dev dependencies in the final image.

### Q: Why is dependency management extra important in AI work?
Fast-moving SDKs, large binary wheels (torch, numpy builds), and non-determinism already in the model; you do not want environment drift to add more. Reproducible installs make eval regressions attributable to your change.

## Further reading

- uv documentation, "Working on projects" (docs.astral.sh/uv/guides/projects).
- Python Packaging User Guide, "Writing your pyproject.toml".
- PEP 621 (project metadata) and PEP 735 (dependency groups).
- Related chapters: [Typing, Dataclasses & Pydantic](/chapters/python-typing-pydantic), [Testing & Deploying FastAPI](/chapters/fastapi-testing-deploying).

## Hands-on practice

Create a small project with uv, add dependencies, break and repair it using the lockfile, and prove two fresh clones install identical versions.

### Setup

```bash
curl -LsSf https://astral.sh/uv/install.sh | sh   # or: pipx install uv
uv --version
```

### Steps

1. `uv init env-lab && cd env-lab`; inspect the generated files and read `.python-version`.
2. `uv add httpx pydantic` and `uv add --dev pytest`. Open `pyproject.toml` and `uv.lock` and find the pinned `httpx` version.
3. Write `main.py` that prints `httpx.__version__` and `sys.executable`; run it with `uv run python main.py`. Note that the interpreter is inside `.venv`.
4. Delete `.venv`, run `uv sync`, and confirm the same version prints.
5. Run `uv lock --upgrade-package httpx` and look at the diff in `uv.lock`.
6. Clone the folder to a second path (without `.venv`) and `uv sync --frozen`; compare `uv pip list` output across both.

### Done when

- [ ] `uv.lock` and `pyproject.toml` exist and both are in git, `.venv` is ignored.
- [ ] `sys.executable` printed a path under `.venv`.
- [ ] Two fresh checkouts list identical package versions.
- [ ] You can explain in one sentence why `uv sync --frozen` is used in CI.

### Stretch

- Add a `Dockerfile` using the layering shown above and compare rebuild times after editing only `main.py`.
