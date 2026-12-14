---
title: Docker & Containers
slug: docker-containers
category: devops-observability
order: 3
must: true
xp: 20
summary: How containers isolate processes using Linux kernel features, how images and layers work, and how to build small, secure, production-ready Node.js images.
readingMinutes: 21
exercises: []
---

## TL;DR

- A **container** is an ordinary Linux process (or group of processes) isolated with kernel features: **namespaces** (what it can see), **cgroups** (what it can use) and a layered **filesystem**. It is not a lightweight VM: containers **share the host kernel**.
- An **image** is an immutable, layered, content-addressed template; a container is a running instance of an image plus a thin writable layer. A **registry** (Docker Hub, ECR, GHCR) stores and distributes images.
- "Works on my machine" disappears because the app, its runtime and its OS-level dependencies ship together as one artifact that runs the same in dev, CI and production.
- Good Dockerfiles use **small base images, layer-cache-friendly ordering, multi-stage builds, a non-root user**, and `exec`-form `CMD` so the Node process receives signals (see [graceful shutdown](/chapters/graceful-shutdown)).
- Containers are **ephemeral**: no state on the container filesystem, config via environment, logs to stdout. Persistent data goes in volumes or external services.

## The problem containers solve

Before containers, deploying meant installing the right Node version, system libraries and config on each server, a recipe that drifts over time ("snowflake servers"). VMs solved isolation but are heavy: each carries a full guest OS, boots in minutes and takes gigabytes. Containers package just the application and its user-space dependencies and start in well under a second, so you can pack many per host and treat them as disposable.

## Containers vs virtual machines

```mermaid
flowchart TB
    subgraph VM["Virtual machines"]
        direction TB
        H1["Hardware"] --> HV["Hypervisor"]
        HV --> G1["Guest OS + kernel"] --> A1["App A"]
        HV --> G2["Guest OS + kernel"] --> A2["App B"]
    end
    subgraph CT["Containers"]
        direction TB
        H2["Hardware"] --> OS["Host OS + ONE shared kernel"]
        OS --> RT["Container runtime (containerd / runc)"]
        RT --> C1["Container A: app + libs"]
        RT --> C2["Container B: app + libs"]
    end
```

*Figure: each VM carries its own kernel on top of a hypervisor; containers share the host kernel through a runtime, so they are lighter but isolated less strongly.*

| | VM | Container |
|---|----|-----------|
| Isolation boundary | Hardware (hypervisor) | Kernel features (namespaces, cgroups) |
| Startup | Seconds to minutes | Milliseconds to seconds |
| Size | GBs | Tens to hundreds of MBs |
| Security isolation | Stronger (separate kernel) | Weaker (kernel shared; a kernel exploit can escape) |
| Runs different OS kernels | Yes | No (Linux containers need a Linux kernel; Docker Desktop on Mac or Windows runs a hidden Linux VM) |

For hostile multi-tenant workloads, sandboxes add another layer (gVisor, Kata Containers, Firecracker microVMs).

## How containers work under the hood

- **Namespaces** give a process its own *view* of a resource: `pid` (own process tree, your app is PID 1), `net` (own network interfaces and ports), `mnt` (own filesystem mounts), `uts` (hostname), `ipc`, `user` (map container root to an unprivileged host user), `cgroup`.
- **cgroups** (control groups) *limit and account for* resources: CPU shares or quota, memory limit, I/O, pids. Exceeding the memory limit gets the process **OOM-killed** (exit code 137).
- **Union/overlay filesystem** (OverlayFS) stacks read-only image layers with one writable layer on top (copy-on-write).
- **Capabilities, seccomp and AppArmor/SELinux** restrict which privileged operations and system calls the process may use. By default Docker drops many capabilities and applies a default seccomp profile.

Docker is a developer-friendly layer over these. The stack today: the `docker` CLI talks to the `dockerd` daemon, which uses **containerd**, which uses **runc** (an OCI-compliant low-level runtime) to create the container. Images and runtimes follow **OCI** (Open Container Initiative) specs, so Podman, containerd, CRI-O and Kubernetes interoperate with the same images.

## Images, layers and registries

An image is a stack of read-only **layers**, each produced by a Dockerfile instruction that changes the filesystem (`RUN`, `COPY`, `ADD`). Layers are identified by a content hash and **shared**: ten services on the same base image store the base layers once. An image is addressed by `repository:tag` (mutable, `node:22-alpine`) or by **digest** (`@sha256:...`, immutable).

```mermaid
flowchart LR
    DF["Dockerfile"] -- "docker build" --> IMG["Image: layers + manifest"]
    IMG -- "docker push" --> REG[("Registry: ECR / GHCR / Docker Hub")]
    REG -- "docker pull" --> HOST["Host or Kubernetes node"]
    HOST -- "docker run" --> CON["Container: image + writable layer"]
```

*Figure: the lifecycle from Dockerfile to a running container, with the registry as the distribution point.*

### The build cache

Docker caches each layer. If an instruction and everything before it are unchanged, the cached layer is reused; **the first changed instruction invalidates all later layers**. So order from least to most frequently changing: base image, system packages, dependency manifests plus install, then application source.

## A production Node.js Dockerfile

```dockerfile
# syntax=docker/dockerfile:1

# ---- build stage: has dev dependencies and compilers ----
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci                       # cached unless the manifests change
COPY . .
RUN npm run build && npm prune --omit=dev

# ---- runtime stage: only what is needed to run ----
FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/package.json ./
USER node                        # do NOT run as root
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://localhost:3000/healthz || exit 1
CMD ["node", "dist/server.js"]   # exec form: node is PID 1 and gets SIGTERM
```

Why each choice matters:

- **Multi-stage build**: compilers, TypeScript and dev dependencies stay in the build stage; the final image is smaller (less to pull, fewer CVEs).
- **Copy manifests before source**: editing a source file does not re-run `npm ci`.
- **`npm ci`** installs exactly from the lockfile: reproducible, unlike `npm install`.
- **`USER node`**: if the app is compromised, the attacker is not root in the container.
- **Exec-form `CMD ["node", ...]`**: shell form (`CMD node server.js`) wraps it in `/bin/sh -c`, which does not forward `SIGTERM`, so `docker stop` waits 10 s and then `SIGKILL`s you, dropping in-flight requests. Handle the signal in the app:

```js
const server = app.listen(3000);
process.on('SIGTERM', () => {
  server.close(async () => { await db.end(); process.exit(0); }); // drain, then exit
  setTimeout(() => process.exit(1), 10_000).unref();               // hard stop
});
```

- **`.dockerignore`**: exclude `node_modules`, `.git`, `.env`, logs and local build output from the build context. This speeds the build and, importantly, keeps secrets out of layers.
- Because Node is PID 1 and does not reap zombie processes or handle signals like an init, some teams add `--init` (tini) when running, particularly if the app spawns child processes.

### Base image choices

| Base | Size (approx.) | Notes |
|------|---------------|-------|
| `node:22` (Debian) | ~1 GB | Full toolchain; easiest, biggest |
| `node:22-slim` | ~200 MB | Debian without extras; glibc, good compatibility |
| `node:22-alpine` | ~150 MB | musl libc instead of glibc: some native modules misbehave or need rebuilding |
| Distroless (`gcr.io/distroless/nodejs22`) | Small | No shell or package manager: smaller attack surface, harder to debug |

Pin versions (a tag or, better, a digest) so builds are reproducible, and rebuild regularly to pick up security patches.

## Running containers

```bash
docker build -t myapp:1.4.2 .
docker run -d --name api -p 8080:3000 \
  -e DATABASE_URL=postgres://... \
  --memory=512m --cpus=1 \
  --read-only --tmpfs /tmp \
  myapp:1.4.2
docker logs -f api          # reads stdout/stderr
docker exec -it api sh      # debug
docker stop api             # SIGTERM, then SIGKILL after the grace period
```

### Networking and storage

- **Networks**: containers on a user-defined bridge network resolve each other by name (Docker's built-in DNS). `-p host:container` publishes a port to the host. Inside a container, `localhost` is the container itself, a classic source of "cannot connect to the database" bugs.
- **Volumes** persist data outside the container's lifecycle (`-v pgdata:/var/lib/postgresql/data`); **bind mounts** map a host directory (handy for local dev). The container's writable layer is deleted with the container.
- **Config and secrets**: pass config by environment variables (twelve-factor). Do not bake secrets into images (they persist in layer history). Use the orchestrator's secret store or a secrets manager. See [secrets management](/chapters/secrets-management).

### Docker Compose

Compose describes a multi-container local stack in one file:

```yaml
services:
  api:
    build: .
    ports: ["3000:3000"]
    environment:
      DATABASE_URL: postgres://app:app@db:5432/app
    depends_on:
      db: { condition: service_healthy }
  db:
    image: postgres:16
    environment: { POSTGRES_PASSWORD: app, POSTGRES_USER: app, POSTGRES_DB: app }
    volumes: [pgdata:/var/lib/postgresql/data]
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U app"]
      interval: 5s
volumes: { pgdata: {} }
```

Compose is great for dev and CI; production usually means an orchestrator such as [Kubernetes](/chapters/kubernetes-basics).

## Security checklist

- Run as **non-root**; drop capabilities; use a **read-only root filesystem** where possible.
- Minimal base image and **scan images** for CVEs (Trivy, Grype, registry scanners) in [CI](/chapters/ci-cd-pipelines).
- Never mount the Docker socket (`/var/run/docker.sock`) into a container: it equals root on the host.
- Avoid `--privileged`.
- Pull from trusted registries; sign and verify images (cosign) in high-assurance setups.
- No secrets in `ENV`, `ARG` or `COPY`ed files. Use BuildKit secret mounts for build-time secrets (`RUN --mount=type=secret,...`).

## Real-world examples

- **Kubernetes** schedules containers as its unit of deployment; essentially all modern cloud-native platforms (ECS, Cloud Run, Fargate, Azure Container Apps) run OCI images.
- **CI systems** run each job in a clean container, so builds are reproducible and isolated. Tools like Testcontainers start a throwaway Postgres or Redis for integration tests.
- **This very course app** can be self-hosted using `docker compose up`, with the code judge running untrusted submissions in short-lived, resource-limited containers.
- **Serverless platforms** such as AWS Lambda support container images, and AWS Fargate and Google Cloud Run run containers without servers to manage. Lambda and Fargate use Firecracker microVMs for stronger isolation.

## Trade-offs

| Choice | Benefit | Cost |
|--------|---------|------|
| Containers vs VMs | Density, speed, portability | Weaker isolation, shared kernel |
| Alpine / distroless | Small, fewer CVEs | musl compat issues, hard to debug without a shell |
| One process per container | Simple lifecycle, scaling, logs | More containers to orchestrate (sidecars for helpers) |
| Large "fat" image | Easy debugging | Slow pulls and deploys, larger attack surface |
| `latest` tag | Convenient | Non-reproducible, rollbacks ambiguous |
| Stateful in containers | Fewer moving parts locally | Data loss risk; prefer managed databases or carefully managed volumes in production |

## Common pitfalls

- **Running as root** and copying everything (including `.env` and `.git`) into the image.
- **Cache-busting order**: `COPY . .` before `npm install` re-installs dependencies on every code change.
- **Shell-form `CMD`**, so `SIGTERM` is not delivered and shutdown is abrupt.
- **Using `latest`** in production, so two nodes may run different code.
- **Storing state in the container filesystem**, then losing it on restart.
- **No memory limit or Node heap awareness**: Node may size its heap from host memory or hit the cgroup limit and get OOM-killed (exit 137). Set a container limit and tune `--max-old-space-size` to roughly 70-75% of it.
- **`localhost` confusion** between containers.
- **Huge images** from leaving build tools, caches (`apt` lists, `npm` cache) and dev dependencies in the final layer. Remember that deleting a file in a later layer does not shrink the image; clean up in the same `RUN`.
- **Ignoring health checks**, so the orchestrator routes traffic to a container that is up but not ready. See [health checks](/chapters/health-checks).

## Interview questions

### Q: What is a container and how does it differ from a VM?

A container is an isolated process on the host's kernel. Isolation comes from Linux namespaces (PID, network, mount, and so on), resource limits from cgroups, and a layered filesystem. A VM virtualizes hardware and runs its own full OS kernel. So containers start faster and are lighter, but share the kernel, giving weaker isolation than a VM.

### Q: What are image layers and why do they matter?

Each filesystem-changing Dockerfile instruction creates a read-only layer, identified by hash. Layers are cached during builds and shared between images and when pulling, which saves time and disk. The cache is invalidated from the first changed instruction onward, so Dockerfile ordering (dependencies before source) directly affects build speed.

### Q: Image vs container?

An image is the immutable template (layers + metadata); a container is a running (or stopped) instance of it with a writable layer and a process. Many containers can run from one image.

### Q: How would you make a Node.js image small and secure?

Use a multi-stage build so build tools and dev dependencies do not reach the runtime stage; choose a slim, alpine or distroless base; `npm ci --omit=dev`; add a `.dockerignore`; run as a non-root user; pin base versions or digests; scan for CVEs in CI; use a read-only filesystem where possible.

### Q: Why does `docker stop` sometimes take 10 seconds?

Docker sends `SIGTERM`, waits the grace period (10 s by default), then `SIGKILL`. If the app does not handle `SIGTERM`, or the shell-form `CMD` made `/bin/sh` PID 1 and it did not forward the signal, nothing exits until the kill. Use exec-form `CMD`, handle `SIGTERM` (stop accepting connections, drain, close pools) and consider `--init`.

### Q: How do containers get resource limits?

Via cgroups. CPU limits throttle the process (quota per period); memory limits are hard: exceeding them triggers the kernel OOM killer. In Kubernetes these are `resources.requests` (scheduling) and `resources.limits` (enforcement).

### Q: How do you persist data from a container?

Mount a volume or bind mount, or better, keep state in an external managed service. The container's own writable layer is lost with the container. In Kubernetes this becomes PersistentVolumes, and stateful workloads need extra care.

### Q: Is a container secure by default?

It is isolated but not a security boundary as strong as a VM. A kernel vulnerability, a privileged container, a mounted Docker socket or running as root can all lead to host compromise. Harden with non-root, dropped capabilities, seccomp, read-only FS, minimal images and, for untrusted code, additional sandboxing like gVisor or microVMs.

## Further reading

- Docker documentation: Dockerfile best practices, multi-stage builds, BuildKit.
- Node.js Docker best practices (the official `nodejs/docker-node` repository's BestPractices guide).
- OCI image and runtime specifications.
- Liz Rice, *Container Security* (O'Reilly).
- Related chapters: [Kubernetes basics](/chapters/kubernetes-basics), [CI/CD pipelines](/chapters/ci-cd-pipelines), [graceful shutdown](/chapters/graceful-shutdown), [serverless](/chapters/serverless), [infrastructure as code](/chapters/infrastructure-as-code).

## Hands-on practice

Containerize a small Node.js HTTP service the production way: multi-stage build, non-root user, small image, health check and clean SIGTERM handling. This exercises the chapter's core idea: an image is an immutable, layered artifact, and a well-built one is small, cache-friendly and safe.

### Setup

```bash
docker --version
node --version   # v24.x
mkdir docker-lab && cd docker-lab && npm init -y && npm i express
```

### Steps

1. Write `server.js` using `express` with `GET /` and `GET /healthz`. On `SIGTERM` call `server.close()` and exit 0.
2. Write a naive single-stage `Dockerfile` (`FROM node:24`, `COPY . .`, `RUN npm install`, `CMD ["node","server.js"]`). Build it and record its size with `docker image ls`.
3. Add a `.dockerignore` with `node_modules`, `.git` and `*.log`.
4. Rewrite the Dockerfile as multi-stage skeleton:

```dockerfile
FROM node:24-alpine AS deps
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev

FROM node:24-alpine
# ... copy node_modules from deps, then source, switch to USER node
```

5. Order the layers so that editing `server.js` does not re-run `npm ci`. Confirm by rebuilding and reading the `CACHED` lines.
6. Add `HEALTHCHECK` using `wget -qO- http://localhost:3000/healthz` and `USER node`.
7. Run it with `docker run -d --name app -p 3000:3000 --read-only --memory 128m <image>`. Then `docker stop app` and time it.

### Done when

- [ ] The final image is under 150 MB (compare with the naive one).
- [ ] `docker exec app id` shows a non-root uid.
- [ ] Changing only `server.js` rebuilds without re-running `npm ci`.
- [ ] `docker stop` returns in well under 10 seconds (no SIGKILL fallback), and `docker ps` shows `healthy`.

### Stretch

- Scan the image with `docker scout quick view` or `trivy image` and fix one finding.
- Pin the base image by digest and explain the trade-off.
