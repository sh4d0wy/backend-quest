---
question: "You have metrics and logs in the app. Where do they go, who reads them and who looks at the graph during an incident? Why does Prometheus pull instead of the app pushing, what happens to the graph when the app restarts, and which three panels would you put on the first dashboard?"
---

You will add a readable access log, then run Prometheus and Grafana in Docker so the metrics from the logging task become a dashboard. This task needs `GET /metrics` and the metric names from [Logging, Metrics & Tracing](/chapters/logging-metrics-tracing) (the logging task). Read [Logging & Monitoring Tools](/chapters/logging-monitoring-tools) first. This is a stretch task.

### What to build

**1. Access log.** Install `morgan` (`npm install morgan`). The setting `ACCESS_LOG` (default off) turns on a morgan access log on stdout in that format, for example `ACCESS_LOG=dev`. Unset, nothing new is printed.

**2. Prometheus.** Write `monitoring/prometheus.yml` with a scrape interval of 2 seconds and one job `ticketing-app` that scrapes `host.docker.internal:3000`. Run the image `prom/prometheus:v3.5.0` as the container `ticketing-prometheus` on the network `ticketing-net`, host port 9091 to container port 9090, with the file mounted read only and `--add-host host.docker.internal:host-gateway` (the container must reach the server on your machine).

**3. Grafana.** Run `grafana/grafana:11.6.0` as the container `ticketing-grafana` on `ticketing-net`, host port 3030 to container port 3000, with `GF_SECURITY_ADMIN_PASSWORD=local-only-grafana`. Nothing is clicked in the UI. Everything is provisioned from files you mount read only:

- a data source with uid `prometheus`, type `prometheus`, url `http://ticketing-prometheus:9090`, as the default,
- a dashboard provider that loads `/var/lib/grafana/dashboards`,
- `monitoring/grafana/dashboard.json`, a dashboard titled `Ticketing` with three panels titled `Request rate`, `Error ratio` and `p95 latency`. Each panel has a query on the data source `prometheus`. Use `$__rate_interval` in the `rate()` ranges. Put the provisioning files under `monitoring/grafana/provisioning/`.

Remove both containers when you are done (`docker rm -f ticketing-prometheus ticketing-grafana`). Earlier checks do not change.

### Done when

Start both containers first (after you wrote the files above):

```bash
docker network create ticketing-net 2>/dev/null
docker run -d --name ticketing-prometheus --network ticketing-net --add-host host.docker.internal:host-gateway -p 9091:9090 -v "$PWD/monitoring/prometheus.yml":/etc/prometheus/prometheus.yml:ro prom/prometheus:v3.5.0
docker run -d --name ticketing-grafana --network ticketing-net -p 3030:3000 -e GF_SECURITY_ADMIN_PASSWORD=local-only-grafana -v "$PWD/monitoring/grafana/provisioning":/etc/grafana/provisioning:ro -v "$PWD/monitoring/grafana/dashboard.json":/var/lib/grafana/dashboards/dashboard.json:ro grafana/grafana:11.6.0
```

Redirect the server's stdout to a file in each start so the checks can read it. Run the checks in order:

- [ ] The access log prints one readable line per request, and only when asked. First run `mkdir -p out`, then start `RESET_DB=1 node src/app.js > out/quiet.log`, run `setup`, and run the command below with `out/quiet.log`. Expected: `0`. Then restart with `ACCESS_LOG=dev RESET_DB=1 node src/app.js > out/access.log`, run `setup` and the same command with `out/access.log`. Expected: `1`:

  ```bash
  curl -s -o /dev/null localhost:3000/v1/venues/$VENUE
  grep -c "GET /v1/venues/$VENUE" out/access.log
  ```
- [ ] Prometheus scrapes the server: its target is `up`, and its own numbers match what `/metrics` says about traffic. Expected: `up`, then `true`:

  ```bash
  for i in $(seq 10); do curl -s -o /dev/null localhost:3000/v1/events/$EVENT; done
  for i in $(seq 30); do curl -s localhost:9091/api/v1/targets | grep -q '"health":"up"' && break; sleep 1; done; curl -s localhost:9091/api/v1/targets | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).data.activeTargets[0].health"
  for i in $(seq 30); do R=$(curl -s 'localhost:9091/api/v1/query?query=sum(http_requests_total)' | node -pe "const r=JSON.parse(require('fs').readFileSync(0,'utf8')).data.result[0]; Boolean(r) && +r.value[1] >= 10"); [ "$R" = true ] && break; sleep 1; done; echo $R
  ```
- [ ] Grafana came up with the data source and the dashboard, no clicks. Expected: `prometheus`, then `Ticketing`, then `OK`:

  ```bash
  for i in $(seq 60); do curl -sf localhost:3030/api/health >/dev/null && break; sleep 1; done
  curl -s -u admin:local-only-grafana localhost:3030/api/datasources | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8'))[0].uid"
  curl -s -u admin:local-only-grafana 'localhost:3030/api/search?query=Ticketing' | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8'))[0].title"
  curl -s -u admin:local-only-grafana localhost:3030/api/datasources/uid/prometheus/health | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).status"
  ```
- [ ] Every panel query is valid PromQL that Prometheus accepts, and the three panels exist. Expected: `Request rate:success Error ratio:success p95 latency:success`:

  ```bash
  node -e '
  const d = JSON.parse(require("fs").readFileSync("monitoring/grafana/dashboard.json", "utf8"));
  (async () => { const out = [];
    for (const p of d.panels) for (const t of p.targets) {
      const q = t.expr.replaceAll("$__rate_interval", "1m");
      const r = await (await fetch("http://localhost:9091/api/v1/query?query=" + encodeURIComponent(q))).json();
      out.push(p.title + ":" + r.status);
    }
    console.log(out.join(" ")); })();'
  ```
