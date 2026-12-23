---
question: "'It works on my machine' ships to production as an image. What is in the image, what is not, and why must a secret never be in a layer even if a later layer deletes it? Why does the order of Dockerfile lines change build time, and what can an attacker do from a container that runs as root?"
---

You will package the server as a small, non-root container image that gets its configuration from the environment and its secrets from mounted files. Read [Docker & Containers](/chapters/docker-containers) first. You need Docker, the Postgres container `ticketing-pg` on the network `ticketing-net` (from the data modeling task), and `docker pull node:24-alpine`.

### What to build

**1. `Dockerfile`** for the server:

- Base image `node:24-alpine`. Install with `npm ci --omit=dev`, so dev dependencies and your tests stay out.
- Copy `package.json` and the lock file and install before you copy the source, so a source change does not reinstall.
- Run as the non-root user `node`, never as root. Files the app writes (for example `out/`) must be writable by that user.
- Start with `node src/app.js` and `EXPOSE 3000`. Do not set `NODE_ENV=production` in the image (production mode needs every secret and is a later concern).

**2. `.dockerignore`** that keeps `node_modules`, `.git`, `.env`, `*.pem`, `*.secret`, `out` and your notes out of the build context, so that no local secret or key can get into an image.

**3. The image `ticketing-app:dev`**, built from the project root with `docker build -t ticketing-app:dev .`.

**4. The container `ticketing-app`** on the network `ticketing-net`, host port 3010 to container port 3000. It needs `DATABASE_URL=postgres://postgres:pw@ticketing-pg:5432/ticketing` (the container reaches Postgres by its container name, not `localhost`). Secrets are never `-e` values. Write `SEED_PASSWORD`, `PAYMENT_WEBHOOK_SECRET` and `JWT_SECRET` to files under `out/secrets/` and mount that folder read only at `/run/secrets`, then point `SEED_PASSWORD_FILE`, `PAYMENT_WEBHOOK_SECRET_FILE` and `JWT_SECRET_FILE` at those files. The secrets task is a stretch task: if your `config.js` does not read `<NAME>_FILE` yet, add that now for these three (when `<NAME>_FILE` is set, read the file and remove its trailing newline; a plain `<NAME>` in the environment still wins). The files are readable by everyone here (`chmod 644`) only so the `node` user of the image can read a bind mount on your disk; in production the platform's secret store mounts them with owner-only modes.

Stop the server on port 3000 first: the container uses the same database, and its first start uses `RESET_DB=1`. Earlier checks do not change, they keep using port 3000.

### Done when

Run the checks in order, from the project folder:

- [ ] The image is small and runs as a non-root user. Expected: `small non-root`:

  ```bash
  docker build -q -t ticketing-app:dev . >/dev/null
  echo $([ "$(docker image inspect -f '{{.Size}}' ticketing-app:dev)" -lt 300000000 ] && echo small) $([ "$(docker run --rm --entrypoint id ticketing-app:dev -u)" != 0 ] && echo non-root)
  ```
- [ ] Local secrets do not get in. A file called `.env` in the project must not be in the image (the block sets a real `.env` of yours aside and puts it back), and no layer command records a secret. Expected: `0` and `0`:

  ```bash
  mkdir -p out; [ -f .env ] && mv .env out/env.keep
  echo 'MARKER_SECRET_123=1' > .env
  docker build -q -t ticketing-app:dev . >/dev/null
  docker run --rm --entrypoint sh ticketing-app:dev -c 'ls -A | grep -c -E "^\.env$"'
  docker history --no-trunc ticketing-app:dev | grep -c -E 'MARKER_SECRET|local-only'
  rm .env; [ -f out/env.keep ] && mv out/env.keep .env
  ```
  Now the mutation, in its own block: without `.dockerignore` the marker must get in. Expected: `1`:

  ```bash
  mkdir -p out; [ -f .env ] && mv .env out/env.keep
  echo 'MARKER_SECRET_123=1' > .env
  mv .dockerignore out/dockerignore.keep
  docker build -q -t ticketing-app:dev . >/dev/null
  docker run --rm --entrypoint sh ticketing-app:dev -c 'ls -A | grep -c -E "^\.env$"'
  mv out/dockerignore.keep .dockerignore; rm .env; [ -f out/env.keep ] && mv out/env.keep .env
  docker build -q -t ticketing-app:dev . >/dev/null
  ```
- [ ] The dependency layer is reused when only source changes. Expected: `cached`:

  ```bash
  echo '// touch' >> src/app.js
  docker build --progress=plain -t ticketing-app:dev . 2>&1 | grep -A1 'RUN npm ci' | grep -q CACHED && echo cached
  ```
  (Remove the `// touch` line afterwards.)
- [ ] The container runs, serves, and got its secrets from files only. Expected: `200`, `200`, `401`, `0`, and a user id other than `0`:

  ```bash
  mkdir -p out/secrets && printf %s local-only-pw-1 > out/secrets/seed_password && printf %s local-only-webhook-secret > out/secrets/webhook_secret && printf %s local-only-jwt-secret-1 > out/secrets/jwt_secret && chmod 644 out/secrets/*
  docker rm -f ticketing-app >/dev/null 2>&1
  docker run -d --name ticketing-app --network ticketing-net -p 3010:3000 -e RESET_DB=1 -e DATABASE_URL=postgres://postgres:pw@ticketing-pg:5432/ticketing -e SEED_PASSWORD_FILE=/run/secrets/seed_password -e PAYMENT_WEBHOOK_SECRET_FILE=/run/secrets/webhook_secret -e JWT_SECRET_FILE=/run/secrets/jwt_secret -v "$PWD/out/secrets":/run/secrets:ro ticketing-app:dev >/dev/null
  for i in $(seq 30); do curl -sf localhost:3010/v1/events >/dev/null && break; sleep 1; done
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3010/v1/events
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3010/auth/login -H 'content-type: application/json' -d '{"email":"alice@example.com","password":"local-only-pw-1"}'
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3010/auth/login -H 'content-type: application/json' -d '{"email":"alice@example.com","password":"wrong"}'
  docker inspect -f '{{.Config.Env}}' ticketing-app | grep -c -E 'local-only-pw-1|local-only-webhook-secret|local-only-jwt-secret-1'
  docker exec ticketing-app id -u
  ```
  When done: `docker rm -f ticketing-app`.
