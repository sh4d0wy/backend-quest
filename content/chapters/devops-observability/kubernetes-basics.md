---
title: Kubernetes Basics
slug: kubernetes-basics
category: devops-observability
order: 4
must: false
xp: 10
summary: The core Kubernetes objects (Pod, Deployment, Service, Ingress, ConfigMap, Secret) and the declarative control-loop model that keeps your containers running.
readingMinutes: 15
exercises: []
---

## TL;DR

- **Kubernetes (K8s)** is a container orchestrator: you declare the *desired state* ("run 3 replicas of this image, reachable on port 80") and controllers continuously reconcile the *actual state* toward it.
- The smallest deployable unit is the **Pod** (one or more tightly coupled containers sharing network and storage). You rarely create Pods directly: a **Deployment** manages a ReplicaSet of identical Pods and gives rolling updates and rollback.
- Pods are ephemeral and their IPs change, so a **Service** gives a stable virtual IP and DNS name that load-balances over matching Pods (selected by **labels**). An **Ingress** routes external HTTP(S) traffic to Services.
- **Probes** (readiness, liveness, startup) tell Kubernetes whether to send traffic or restart the container; **requests and limits** drive scheduling and enforcement.
- Config is separated from images with **ConfigMaps** and **Secrets**. Secrets are only base64-encoded by default, not encrypted, so enable encryption at rest and tight RBAC.

## Why an orchestrator

One container on one host is easy with [Docker](/chapters/docker-containers). Production asks harder questions: which host has capacity, what happens when a node dies, how do I deploy without downtime, how do I scale to 20 copies, how do containers find each other, how do I roll back? Kubernetes (open-sourced by Google in 2014, inspired by its internal Borg system) answers these with a declarative API.

## Architecture

```mermaid
flowchart TB
    U["kubectl / CI"] --> API
    subgraph CP["Control plane"]
        API["kube-apiserver"] <--> ETCD[("etcd: cluster state")]
        SCH["kube-scheduler"] --> API
        CM["controller-manager"] --> API
    end
    subgraph N1["Worker node 1"]
        K1["kubelet"] --> CR1["container runtime"]
        KP1["kube-proxy"]
        P1["Pod"] 
        P2["Pod"]
    end
    subgraph N2["Worker node 2"]
        K2["kubelet"] --> CR2["container runtime"]
        KP2["kube-proxy"]
        P3["Pod"]
    end
    API <--> K1
    API <--> K2
```

*Figure: the control plane stores state in etcd and exposes the API; schedulers and controllers watch it; a kubelet on each node runs the Pods assigned to it.*

- **kube-apiserver**: the single front door (REST); everything talks to it, and it is the only component that reads or writes **etcd**, the consistent key-value store (Raft-based, see [leader election and consensus](/chapters/leader-election-consensus)) holding all cluster state.
- **Scheduler**: assigns unscheduled Pods to nodes based on resource requests, affinity rules, taints and tolerations.
- **Controller manager**: runs control loops (Deployment, ReplicaSet, Node, Job controllers...) that compare desired and actual state and act.
- **kubelet**: node agent; makes sure the containers of Pods assigned to its node are running and healthy, via the container runtime (containerd, CRI-O).
- **kube-proxy / CNI**: implement Service virtual IPs and Pod networking. Every Pod gets its own IP and can reach every other Pod without NAT.

### The reconciliation loop

The core idea: controllers run `observe, compare, act` forever. Kill a Pod and the ReplicaSet controller sees 2 of 3 desired and creates a new one. This is **self-healing**, and it is why you write YAML describing *what* you want, not scripts describing *how*.

## Core objects

### Pod

One or more containers sharing a network namespace (same IP, `localhost` between them) and volumes. Multi-container Pods are for **sidecars** (log shipper, proxy such as a [service mesh](/chapters/service-mesh) sidecar) and **init containers** (run to completion before the app starts, for example run migrations or wait for a dependency). Pods are mortal: when they die they are replaced, not repaired.

### Deployment

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  replicas: 3
  selector:
    matchLabels: { app: api }
  strategy:
    type: RollingUpdate
    rollingUpdate: { maxSurge: 1, maxUnavailable: 0 }
  template:
    metadata:
      labels: { app: api }
    spec:
      containers:
      - name: api
        image: ghcr.io/acme/api:1.4.2
        ports: [{ containerPort: 3000 }]
        envFrom:
        - configMapRef: { name: api-config }
        - secretRef: { name: api-secrets }
        resources:
          requests: { cpu: "250m", memory: "256Mi" }
          limits: { memory: "512Mi" }
        readinessProbe:
          httpGet: { path: /readyz, port: 3000 }
          periodSeconds: 5
        livenessProbe:
          httpGet: { path: /healthz, port: 3000 }
          initialDelaySeconds: 10
          periodSeconds: 10
```

A Deployment creates a **ReplicaSet** (which keeps N Pods alive). Changing the Pod template (a new image tag) creates a new ReplicaSet and the Deployment shifts Pods gradually from old to new: a **rolling update**. With `maxUnavailable: 0, maxSurge: 1` it starts one new Pod, waits until it is **Ready**, then terminates one old Pod. `kubectl rollout undo deployment/api` rolls back to the previous ReplicaSet.

```mermaid
sequenceDiagram
    autonumber
    participant D as Deployment controller
    participant Old as ReplicaSet v1 (3 Pods)
    participant New as ReplicaSet v2 (0 Pods)
    D->>New: scale to 1 (maxSurge)
    New-->>D: Pod Ready (readiness probe passed)
    D->>Old: scale to 2
    D->>New: scale to 2
    New-->>D: Pod Ready
    D->>Old: scale to 1
    D->>New: scale to 3
    D->>Old: scale to 0 (kept for rollback)
```

*Figure: a rolling update moves replicas one step at a time, gated by readiness, so capacity never drops.*

Readiness is the gate that makes rolling updates safe; without a correct probe, Kubernetes sends traffic to Pods that are not ready. Compare strategies in [blue-green deployment](/chapters/blue-green-deployment) and [canary releases](/chapters/canary-releases).

### Service and Ingress

A Service selects Pods by label and provides a stable address:

```yaml
apiVersion: v1
kind: Service
metadata: { name: api }
spec:
  selector: { app: api }
  ports: [{ port: 80, targetPort: 3000 }]
  type: ClusterIP
```

Types: **ClusterIP** (internal only, default), **NodePort** (opens a port on every node), **LoadBalancer** (provisions a cloud load balancer), and **ExternalName**. Inside the cluster other Pods reach it at `http://api` (or `api.<namespace>.svc.cluster.local`) via cluster DNS, which is the platform's built-in [service discovery](/chapters/service-discovery). Only Pods that are **Ready** are in the Service's endpoints.

An **Ingress** (implemented by a controller such as NGINX, Traefik or a cloud ALB) maps hostnames and paths to Services, terminates TLS and acts like an [API gateway](/chapters/api-gateway) or [load balancer](/chapters/load-balancing). The newer **Gateway API** is its more expressive successor.

```mermaid
flowchart LR
    C["Client"] --> IN["Ingress (host/path rules, TLS)"]
    IN --> SV["Service api (stable ClusterIP + DNS)"]
    SV --> A["Pod api-1"]
    SV --> B["Pod api-2"]
    SV --> D["Pod api-3"]
```

*Figure: external traffic reaches an Ingress, which routes to a Service that spreads load over Ready Pods.*

### ConfigMap, Secret, namespaces

- **ConfigMap**: non-sensitive config injected as env vars or mounted files. **Secret**: same shape for sensitive values, but only base64-encoded unless you enable encryption at rest or use an external store (External Secrets Operator, cloud KMS). See [secrets management](/chapters/secrets-management). Changing a ConfigMap does not restart Pods automatically (env vars are read at start), which is a common trap.
- **Namespaces** partition a cluster (per team or environment) for names, quotas and RBAC; they are not a hard security boundary on their own.
- Other objects worth knowing: **Job/CronJob** (run-to-completion and scheduled tasks, the home of [background jobs](/chapters/async-processing-background-jobs)), **StatefulSet** (stable identity and storage for databases and brokers), **DaemonSet** (one Pod per node, for log agents), **PersistentVolumeClaim** (request durable storage).

## Probes and resources

- **Readiness probe**: failing removes the Pod from Service endpoints (no traffic) but does not restart it. Use for "can I serve now", including warm-up and dependency checks.
- **Liveness probe**: failing makes kubelet **restart** the container. Use only to detect a truly stuck process; do not check external dependencies there, or a database blip will restart your whole fleet.
- **Startup probe**: gives slow-starting apps time before liveness begins.
- **Requests** are what the scheduler reserves; **limits** are the cap. Exceeding a memory limit gets the container **OOMKilled**; exceeding a CPU limit gets it **throttled**. Requests equal to limits gives the `Guaranteed` QoS class; this is also why a missing request makes bin-packing and [autoscaling](/chapters/autoscaling) meaningless.

Combine probes with [graceful shutdown](/chapters/graceful-shutdown): on termination Kubernetes removes the Pod from endpoints and sends `SIGTERM`, waiting `terminationGracePeriodSeconds` (30 s default) before `SIGKILL`. Endpoint removal and signal are concurrent, so a short `preStop` sleep helps drain in-flight requests.

## Day-to-day commands

```bash
kubectl apply -f deploy.yaml            # declare desired state
kubectl get pods -o wide
kubectl describe pod api-7d9f-abcde     # events: scheduling, image pull, probe failures
kubectl logs -f deploy/api --tail=100
kubectl rollout status deploy/api
kubectl rollout undo deploy/api
kubectl port-forward svc/api 8080:80
```

Pod stuck states to recognize: `Pending` (no node fits requests or unbound volume), `ImagePullBackOff` (bad tag or credentials), `CrashLoopBackOff` (container keeps exiting; read `kubectl logs --previous`), `OOMKilled`.

## Real-world examples

- Managed offerings (**GKE, EKS, AKS**) run the control plane for you; most companies use them rather than operating etcd themselves.
- **Helm** (templated packages) and **Kustomize** (overlays) manage YAML per environment; **GitOps** tools such as Argo CD and Flux sync cluster state from a Git repository. See [infrastructure as code](/chapters/infrastructure-as-code).
- Cluster-level observability usually means Prometheus scraping Pods by annotations or ServiceMonitors plus a log agent DaemonSet; see [logging, metrics and tracing](/chapters/logging-metrics-tracing).
- Alternatives for simpler needs: **AWS ECS/Fargate**, **Google Cloud Run**, **Nomad**, or a plain PaaS.

## Trade-offs

| Choice | Pros | Cons |
|--------|------|------|
| Kubernetes | Self-healing, declarative, rich ecosystem, portable across clouds | Large operational and learning cost; easy to over-engineer for small apps |
| Managed K8s | Less control-plane toil | Cost, version-upgrade cadence, cloud coupling in add-ons |
| Many small Pods | Fine-grained scaling | Overhead, more network hops |
| Stateful workloads on K8s | Unified platform | Harder than stateless; managed databases are often safer |
| Sidecars | Cross-cutting features without code changes | Extra CPU and memory per Pod, more complexity |

## Common pitfalls

- **No resource requests/limits**: noisy neighbours, bad scheduling, OOM surprises; or CPU limits set too low causing throttling and latency.
- **Liveness probe hitting dependencies** (database), causing cascading restarts. Readiness may check dependencies; liveness should not.
- **Missing readiness probe**: rolling updates send traffic to Pods before they are ready.
- **`latest` image tags**: no reproducible rollout and `imagePullPolicy` surprises.
- **Single replica** with no `PodDisruptionBudget`: node drain or upgrade causes downtime.
- **Treating Secrets as secure** because they are "Secrets".
- **Ignoring SIGTERM** so every rollout drops requests.
- **Running as root / privileged Pods** with no `securityContext` or network policy (all Pods can talk to all Pods by default).
- **Storing state on Pod filesystems** (lost on reschedule).

## Interview questions

### Q: What is Kubernetes and what problems does it solve?

A container orchestrator. It schedules containers onto a cluster of machines, restarts failed ones, scales replicas, performs rolling updates and rollbacks, provides service discovery and load balancing, and manages config and secrets, all driven by declarative desired state reconciled by controllers.

### Q: Explain Pod, ReplicaSet, Deployment.

A Pod is the smallest unit: one or more containers sharing network and volumes. A ReplicaSet keeps a specified number of identical Pods running. A Deployment manages ReplicaSets and adds declarative updates: rolling updates, rollbacks and history. You normally create Deployments, not bare Pods.

### Q: How does a Service work and how do Pods find each other?

Pod IPs are ephemeral, so a Service provides a stable ClusterIP and DNS name and load-balances across the Ready Pods matching its label selector (via kube-proxy rules or eBPF). Pods address each other by Service DNS name through CoreDNS.

### Q: Readiness vs liveness probes?

Readiness decides whether the Pod receives traffic; failing removes it from Service endpoints without restarting. Liveness decides whether the container is stuck and should be restarted. Wrong liveness checks cause restart storms; wrong readiness checks cause errors during deploys.

### Q: Walk through what happens on `kubectl apply` of a new Deployment.

kubectl sends the object to the API server, which validates it and stores it in etcd. The Deployment controller creates a ReplicaSet; the ReplicaSet controller creates Pod objects; the scheduler binds each to a node by requests, affinity and taints; the node's kubelet sees its assigned Pod, pulls the image, starts the containers through the runtime and reports status; once readiness passes, the Pod joins the Service endpoints.

### Q: How does a rolling update avoid downtime?

It replaces Pods gradually, bounded by `maxSurge` and `maxUnavailable`, and only advances when new Pods pass readiness. The old Pods drain on SIGTERM while the Service stops sending them new connections. If new Pods never become ready, the rollout stalls and the old version keeps serving, and you can `rollout undo`.

### Q: Requests vs limits?

Requests are guaranteed resources used by the scheduler; limits are the ceiling enforced at runtime. CPU over limit is throttled; memory over limit is OOM-killed. Autoscalers use requests as the denominator for utilization.

### Q: When would you not use Kubernetes?

For a small team with a few services, a PaaS or managed container service (Cloud Run, ECS/Fargate, App Runner) gives most of the benefit with far less operational overhead. Kubernetes pays off with many services, multiple teams, and a need for portability or custom platforms.

## Further reading

- Kubernetes documentation: Concepts (Workloads, Services and Networking) and the Tasks pages.
- Kelsey Hightower, *Kubernetes the Hard Way* for a bottom-up understanding.
- *Kubernetes Up and Running* (Burns, Beda, Hightower).
- Related chapters: [Docker and containers](/chapters/docker-containers), [autoscaling](/chapters/autoscaling), [health checks](/chapters/health-checks), [CI/CD pipelines](/chapters/ci-cd-pipelines), [canary releases](/chapters/canary-releases).

## Hands-on practice

Run a local Kubernetes cluster with kind, deploy a Node.js service with probes and resource limits, then watch Kubernetes heal it, roll it out and roll it back. This exercises the chapter's core idea: you declare desired state and controllers continuously reconcile reality towards it.

### Setup

Docker, plus kind and kubectl:

```bash
brew install kind kubectl     # or use the install docs for your OS
kind create cluster --name lab
kubectl get nodes
```

### Steps

1. Write a tiny Node.js server with `/` returning `{"version":"1"}`, `/healthz` and `/ready`, and a Dockerfile. Build it as `demo:1` and load it with `kind load docker-image demo:1 --name lab`.
2. Write `deployment.yaml` with `replicas: 3`, `image: demo:1`, `imagePullPolicy: IfNotPresent`, requests/limits (`cpu: 100m`, `memory: 128Mi`), and `readinessProbe` and `livenessProbe` on those paths.
3. Write `service.yaml` (ClusterIP, port 80 to 3000). Apply both and run `kubectl get pods -w`.
4. Reach the service with `kubectl port-forward svc/demo 8080:80` and `curl localhost:8080`.
5. Delete one pod with `kubectl delete pod <name>` and watch the ReplicaSet recreate it.
6. Change the code to return version 2, build `demo:2`, load it, and run `kubectl set image deployment/demo demo=demo:2`. Watch with `kubectl rollout status deployment/demo`.
7. Break the new version (make `/ready` return 500), roll out `demo:3`, and observe that the rollout stalls without taking down the healthy Pods. Recover with `kubectl rollout undo deployment/demo`.
8. Inspect with `kubectl describe pod` and `kubectl logs` to find the failed probe events.

### Done when

- [ ] `kubectl get pods` shows 3 Ready replicas and a deleted pod is replaced within seconds.
- [ ] During the `demo:2` rollout, `curl` in a loop never fails.
- [ ] The broken `demo:3` rollout leaves old Pods serving, and `rollout undo` restores version 2.
- [ ] You can point at the event that says a readiness probe failed.

### Stretch

- Add a `maxUnavailable: 0` / `maxSurge: 1` strategy and compare the rollout.
- Set a memory limit of 16Mi and trigger an `OOMKilled` restart with a memory-hungry endpoint.
