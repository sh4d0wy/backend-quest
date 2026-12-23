---
question: "Sale day starts at noon and traffic jumps 10 times in two minutes. How many servers do you run at 11:59, and what scales them at 12:01? Why does a naive autoscaler flap up and down, what do a stabilization window and a cooldown fix, and which things (the database, a cold start, a warm cache) autoscaling cannot fix?"
---

You will describe an autoscaler for Kubernetes and then build the decision rule yourself, so you can test how it behaves on a recorded traffic curve. This is a stretch task. It needs the `k8s/` folder from the Kubernetes task (the Deployment `ticketing-app`, with CPU requests set). Read [Autoscaling](/chapters/autoscaling) first. There is no cluster in this course and none is needed: the checks run on a plain machine with Docker (`kubeconform` and `yq` as in the Kubernetes task, which needs internet for the first run, then reads the schemas from `out/kubeconform-cache`) and Node.js.

### What to build

**1. `k8s/hpa.yaml`**, a HorizontalPodAutoscaler (`autoscaling/v2`) named `ticketing-app` that targets the Deployment `ticketing-app`: between 2 and 10 replicas, scaling on average CPU utilization 60%, and a `behavior.scaleDown.stabilizationWindowSeconds` of 300 (scale up fast, scale down slowly).

**2. `src/experiments/autoscaler.js`**, the same idea as a pure function you can test, plus a command line. The input is a JSON array with the total requests per second at each tick (one tick is one decision). The replicas start at `min`. For every tick, in this order:

1. `desired = ceil(load / target)`, limited to `min` and `max`. If the load per replica is within the tolerance of the target, `|load / (current * target) - 1| <= tolerance`, then `desired = current` (no change for small noise).
2. Remember `desired` in a history.
3. If `desired` is above `current`, scale up to `desired` at once.
4. If `desired` is below `current`: take the highest `desired` of the last `window` ticks (this tick included). Scale down to it only if it is below `current` and at least `cooldown` ticks have passed since the last change of replicas (a change at tick `t` allows the next scale down at tick `t + cooldown`; before any change nothing blocks).
5. Write down the replicas after this tick.

Write it as a function (`createAutoscaler` or a plain `simulate(series, options)`, your choice) and a command line:

`node src/experiments/autoscaler.js <file> [--target 50] [--min 2] [--max 10] [--window 3] [--cooldown 2] [--tolerance 0.1]`

It prints two lines: `replicas: <the replicas after each tick, separated by spaces>` and `changes: <the number of ticks where the replicas differ from the tick before, the start being min>`.

**3. A unit test** in `test/autoscaler.test.js` with at least 4 cases written from known data (spike, slow decay, the max limit, the tolerance). Write down in your notes what autoscaling does not fix.

Earlier checks do not change.

### Done when

Run the checks in order, from the project folder. First define the helper and the recorded load:

```bash
ky() { docker run --rm -v "$PWD/k8s":/k8s:ro mikefarah/yq:4.44.3 "$@"; }
mkdir -p out
node -e "require('fs').writeFileSync('out/load.json', JSON.stringify([60,60,120,300,450,150,450,150,450,150,450,700,150,100,100,100,100,100,100,100]))"
node -e "require('fs').writeFileSync('out/noise.json', JSON.stringify([105,105,105]))"
```

- [ ] The HPA is valid and points at your Deployment, with the limits and the slow scale down. All six files (the five of the Kubernetes task and the HPA) are found and valid. Expected: `Valid: 6, Invalid: 0, Errors: 0`, then `ticketing-app Deployment 2 10 60 300`:

  ```bash
  mkdir -p out/kubeconform-cache && docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/k8s":/k8s:ro -v "$PWD/out/kubeconform-cache":/cache ghcr.io/yannh/kubeconform:v0.6.7 -cache /cache -strict -summary /k8s | grep -o 'Valid: 6, Invalid: 0, Errors: 0'
  echo $(ky '.spec.scaleTargetRef.name' /k8s/hpa.yaml) $(ky '.spec.scaleTargetRef.kind' /k8s/hpa.yaml) $(ky '.spec.minReplicas' /k8s/hpa.yaml) $(ky '.spec.maxReplicas' /k8s/hpa.yaml) $(ky '.spec.metrics[0].resource.target.averageUtilization' /k8s/hpa.yaml) $(ky '.spec.behavior.scaleDown.stabilizationWindowSeconds' /k8s/hpa.yaml)
  ```
- [ ] Your unit tests pass and there are enough of them. Expected: `enough`, then `# fail 0`:

  ```bash
  node --test --test-reporter=tap test/autoscaler.test.js 2>&1 | grep -E '^# (fail|tests)' | awk '/^# fail/{print} /^# tests/{print ($3>=4) ? "enough" : "few"}'
  ```
- [ ] The default rules give a calm curve: it follows the spike, holds on the dips, and goes down late. Expected: `replicas: 2 2 3 6 9 9 9 9 9 9 9 10 10 10 3 3 2 2 2 2` and `changes: 6`:

  ```bash
  node src/experiments/autoscaler.js out/load.json
  ```
- [ ] Each rule is doing work. Without the window and the cooldown the same traffic flaps (expected `replicas: 2 2 3 6 9 3 9 3 9 3 9 10 3 2 2 2 2 2 2 2` and `changes: 12`). A lower `max` clamps (expected `replicas: 2 2 3 6 6 6 6 6 6 6 6 6 6 6 3 3 2 2 2 2` and `changes: 4`). Noise inside the tolerance does nothing, and with tolerance 0 it scales (expected `replicas: 2 2 2` / `changes: 0`, then `replicas: 3 3 3` / `changes: 1`):

  ```bash
  node src/experiments/autoscaler.js out/load.json --window 1 --cooldown 0
  node src/experiments/autoscaler.js out/load.json --max 6
  node src/experiments/autoscaler.js out/noise.json
  node src/experiments/autoscaler.js out/noise.json --tolerance 0
  ```
