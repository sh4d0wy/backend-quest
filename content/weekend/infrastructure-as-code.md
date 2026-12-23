---
question: "The whole platform exists only in the commands you typed over three months. The laptop dies. How long to get it back, and how sure are you it is the same? What does 'declarative' buy you over a shell script, what is drift, and how would the same file look for a cloud account?"
---

You will describe every piece of the platform that you started by hand as one file, so a single command builds it and a second run changes nothing. This is a stretch task. It needs the Docker task (the image `ticketing-app:dev`, the `out/secrets/` files). The tool is Docker Compose (the `docker compose` command, version 2.20 or newer), which is the free, local version of the same idea as Terraform or OpenTofu: a declared desired state that a tool makes true. Read [Infrastructure as Code](/chapters/infrastructure-as-code) first. In your notes, write how the same file would look in OpenTofu for a cloud account (resources, state, plan and apply), and what you would keep out of version control.

### What to build

A file `compose.yaml` with the project name `ticketing`, one network whose `name:` is `ticketing-net` (without `name:` Compose prefixes the project name and the hand-run containers could not join it), and these three services, which are all the checks need. The container names and host ports are the ones you used by hand, so every earlier check keeps working:

| Service | Container | Host port | Notes |
|---|---|---|---|
| `postgres` | `ticketing-pg` | 5440 | image `postgres:17`, started with `wal_level=logical`, database `ticketing`, user `postgres`, password `pw`, data in a named volume |
| `payments` | `ticketing-payments` | 3300 | built from your `Dockerfile` (the same image `ticketing-app:dev` with the command `node payments/server.js`) |
| `app` | `ticketing-app` | 3010 (container port 3000) | built from your `Dockerfile`, `DATABASE_URL` points at the service `postgres`, `PAYMENTS_URL` at the service `payments` |

Rules:

- Every service has a `healthcheck` (a command that exits 0 when it is healthy; for payments, any HTTP answer counts) and the ones that need another start only after it is healthy (`depends_on` with `condition: service_healthy`).
- No secret value is written in the file. The app and payments take their secrets through the top-level `secrets:` of Compose from the files in `out/secrets/` (as in the Docker task, and add `payments_key` with `printf %s local-only-payments-key > out/secrets/payments_key`), read through the `_FILE` settings. The database password `pw` of the dev database is the one allowed literal.
- The app's `RESET_DB` comes from your shell (`RESET_DB: ${RESET_DB:-}`), so a normal start keeps the data.
- Optional, not checked: add `redis` (`ticketing-redis`, 6380), `kafka` (`ticketing-kafka`, 9094) and `minio` (`ticketing-minio`, 9010 and 9011) if you built those tasks, with the same images, ports and options as the `docker run` lines you used (the Redis, Kafka and CDN tasks). The app does not turn their features on: every setting that enables them stays unset.
- The payments service reads its key through `PAYMENTS_API_KEY_FILE` here (the same rule as `config.js`: a file path, trailing newline removed, the plain variable wins). If your `payments/server.js` reads only `PAYMENTS_API_KEY`, add that.

Before the first run, remove the containers you started by hand and the network (the data inside them is lost, the next `RESET_DB=1` start recreates the seed): `docker rm -f ticketing-pg ticketing-payments ticketing-app` (and `ticketing-redis`, `ticketing-kafka`, `ticketing-minio` if you added them to the file) and then `docker network rm ticketing-net`, which fails while any container is still attached. List them with `docker network inspect ticketing-net -f '{{range .Containers}}{{.Name}} {{end}}'` and remove each one that is not in the file, including the follower (`docker rm -f -v ticketing-pg-r1`), Redis, Memcached, MinIO, Prometheus, Grafana and `ticketing-pg-restore`. The follower was copied from the old leader and cannot follow the new Compose leader, so it is gone for good here: the replication task's fixture (both blocks, including the `rep` role and the `pg_hba` line on the leader) recreates it against the Compose leader when a later task (the multi-region one) needs it. Stop your dev server on 3000 if it uses the database.

Earlier checks do not change.

### Done when

Run the checks in order, from the project folder:

- [ ] The file is valid and describes the three services. Expected: `exit=0`, then `app payments postgres`:

  ```bash
  docker compose config -q; echo exit=$?
  for S in app payments postgres; do docker compose config --services | grep -qx $S && echo $S; done | paste -sd' ' -
  ```
- [ ] One command builds everything and waits until every service is healthy. Expected: `exit=0`, then `3`:

  ```bash
  RESET_DB=1 docker compose up -d --build --wait; echo exit=$?
  docker compose ps --format '{{.Name}} {{.Health}}' | grep -c -E '^ticketing-(app|payments|pg) healthy$'
  ```
- [ ] It is the same platform as before: names, ports, the logical WAL level, and the app answers. Expected: `ticketing-app 3010`, `ticketing-payments 3300`, `ticketing-pg 5440`, then `logical`, then `200`:

  ```bash
  for c in ticketing-app ticketing-payments ticketing-pg; do echo $c $(docker inspect -f '{{range $p,$b := .NetworkSettings.Ports}}{{range $b}}{{.HostPort}} {{end}}{{end}}' $c | tr ' ' '\n' | sort -u | tr '\n' ' '); done
  docker exec ticketing-pg psql -U postgres -tAc 'show wal_level'
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3010/v1/venues
  ```
- [ ] Running it again changes nothing, and it repairs drift: a container someone stopped by hand comes back. Expected: `0`, then `true`:

  ```bash
  RESET_DB=1 docker compose up -d --wait 2>&1 | grep -c -i recreat
  docker stop ticketing-payments >/dev/null; RESET_DB=1 docker compose up -d --wait >/dev/null 2>&1; docker inspect -f '{{.State.Running}}' ticketing-payments
  ```
- [ ] No secret value is in the rendered file. Expected: `0`:

  ```bash
  docker compose config | grep -c 'local-only-'
  ```

After the checks, run `RESET_DB= docker compose up -d --wait` once, so that the app container stops carrying the reset (a restart of it must keep the data).

When you are done with the stack, `docker compose down` (add `-v` to delete the database volume too).
