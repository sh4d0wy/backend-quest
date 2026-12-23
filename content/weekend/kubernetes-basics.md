---
question: "A pod is killed at 2 a.m. How does the cluster notice, how does traffic stop going to it, and who starts the replacement? What is the difference between a liveness and a readiness probe, why do requests and limits matter, and how do you roll out a new image without dropping a request?"
---

You will describe the server for Kubernetes as plain manifests and check them without a cluster. This is a stretch task and needs the image `ticketing-app:dev` from the Docker task. Read [Kubernetes Basics](/chapters/kubernetes-basics) first. There is no cluster in this course, and none is needed: every check below runs on a plain machine with Docker and reads only the files in `k8s/`, with two images, `ghcr.io/yannh/kubeconform:v0.6.7` (validates manifests against the Kubernetes schemas; the first run downloads the schemas into `out/kubeconform-cache`, so it needs internet once; without `-cache` every run downloads them) and `mikefarah/yq:4.44.3` (reads YAML). A real cluster (for example `kind`) is optional, and nothing checks it.

### What to build

Five files in the folder `k8s/`, each with one object, all in the default namespace:

- `configmap.yaml`: a ConfigMap `ticketing-config` with the plain settings (`PORT`, `DATABASE_URL`, `PAYMENTS_URL`, and the `*_FILE` settings of the secrets pointing under `/run/secrets`). No secret value belongs here.
- `secret.yaml`: a Secret `ticketing-secrets` with `stringData` and fake values (`local-only-...`) for `SEED_PASSWORD`, `PAYMENT_WEBHOOK_SECRET` and `JWT_SECRET`. A real secret is never committed: write in your notes how a real one would arrive (sealed secrets, an external secrets operator, or the platform).
- `deployment.yaml`: a Deployment `ticketing-app` with 2 replicas of the image `ticketing-app:dev` (`imagePullPolicy: IfNotPresent`), the label `app: ticketing-app`, container port 3000, a rolling update that never removes a pod before its replacement is ready (`maxUnavailable: 0`), environment from the ConfigMap, the Secret mounted read only as files at `/run/secrets`, a readiness probe and a liveness probe (use `/readyz` and `/healthz` if you built graceful shutdown, otherwise `/v1/venues` for both), CPU and memory requests, a memory limit, and the pod running as a non-root user (set `runAsNonRoot: true`; the image's user `node` is a name, and Kubernetes cannot verify a name, so also set the number `runAsUser: 1000`).
- `service.yaml`: a Service `ticketing-app` (port 80 to the number `targetPort: 3000`, not a port name).
- `ingress.yaml`: an Ingress for the host `ticketing.localtest.me` that sends `/` to the Service.

Earlier checks do not change.

### Done when

Run the checks in order, from the project folder, after defining the helpers (`ky` reads one YAML expression, `same` compares two values):

```bash
ky() { docker run --rm -v "$PWD/k8s":/k8s:ro mikefarah/yq:4.44.3 "$@"; }
same() { [ -n "$1" ] && [ "$1" != null ] && [ "$1" = "$2" ] && echo true || echo false; }
```

- [ ] Every manifest is valid for the Kubernetes schemas, with unknown fields rejected. Misspell a field (`replica:`) to see it fail. All five files are found and valid (a missing file makes the count drop). Expected: `Valid: 5, Invalid: 0, Errors: 0`:

  ```bash
  mkdir -p out/kubeconform-cache && docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/k8s":/k8s:ro -v "$PWD/out/kubeconform-cache":/cache ghcr.io/yannh/kubeconform:v0.6.7 -cache /cache -strict -summary /k8s | grep -o 'Valid: 5, Invalid: 0, Errors: 0'
  ```
- [ ] The objects point at each other correctly: the Service selects the Deployment's pods, the Service forwards to the container port, the Ingress targets the Service, and the Deployment's own selector matches its pods. A wrong label here is the classic "everything is green and no traffic arrives". Expected: `true true true true`:

  ```bash
  echo $(same "$(ky '.spec.selector.app' /k8s/service.yaml)" "$(ky '.spec.template.metadata.labels.app' /k8s/deployment.yaml)") \
       $(same "$(ky '.spec.ports[0].targetPort' /k8s/service.yaml)" "$(ky '.spec.template.spec.containers[0].ports[0].containerPort' /k8s/deployment.yaml)") \
       $(same "$(ky '.spec.rules[0].http.paths[0].backend.service.name' /k8s/ingress.yaml)" "$(ky '.metadata.name' /k8s/service.yaml)") \
       $(same "$(ky '.spec.selector.matchLabels.app' /k8s/deployment.yaml)" "$(ky '.spec.template.metadata.labels.app' /k8s/deployment.yaml)")
  ```
- [ ] The pod can be operated: both probes, requests and limit are set, it runs as non-root, and a rollout never drops below the desired count. Expected: `[true,true,true,true] true 0`:

  ```bash
  ky '.spec.template.spec.containers[0] | [has("readinessProbe"), has("livenessProbe"), .resources.requests.cpu != null, .resources.limits.memory != null]' /k8s/deployment.yaml -o=json -I0
  ky '(.spec.template.spec.securityContext.runAsNonRoot // .spec.template.spec.containers[0].securityContext.runAsNonRoot) == true' /k8s/deployment.yaml
  ky '.spec.strategy.rollingUpdate.maxUnavailable' /k8s/deployment.yaml
  ```
- [ ] Secrets are handled like secrets: the ConfigMap holds none of the secret names, and the pod gets the Secret as a volume of the Secret you defined. Expected: `0` and `true`:

  ```bash
  ky '.data | keys' /k8s/configmap.yaml -o=json -I0 | grep -c -E '"(SEED_PASSWORD|JWT_SECRET|PAYMENT_WEBHOOK_SECRET)"'
  same "$(ky '[.spec.template.spec.volumes[].secret.secretName] | .[0]' /k8s/deployment.yaml)" "$(ky '.metadata.name' /k8s/secret.yaml)"
  ```
