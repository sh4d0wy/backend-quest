---
question: "Customers book from public Wi-Fi, and the payment provider calls our webhook. Where does TLS end: at a load balancer, at the app, or all the way to the database? How do certificates get issued and renewed, what does HSTS protect, what would a stolen private key allow, and what do you do about service to service traffic inside the network?"
---

You will serve the whole platform over HTTPS on your own machine. Read [HTTPS & TLS](/chapters/https-tls) first. `openssl` must be installed.

### What to build

- Make a self signed certificate for `localhost`. It must have a subject alternative name, otherwise clients refuse it:

  ```bash
  openssl req -x509 -newkey rsa:2048 -nodes -keyout key.pem -out cert.pem -days 30 -subj '/CN=localhost' -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1'
  ```

  Add `*.pem` to `.gitignore`. A private key never goes into git.
- When the settings `TLS_CERT_FILE` and `TLS_KEY_FILE` are set, also start an HTTPS server on `HTTPS_PORT` (default `3443`) with `node:https`, the same request handler, and `minVersion: 'TLSv1.2'`. The HTTP server keeps working as in the earlier tasks, and the WebSocket upgrade works on both. Without the two settings only HTTP starts.
- Over HTTPS every response has `Strict-Transport-Security: max-age=<n>`, where `n` is the setting `HSTS_MAX_AGE` (default one year in seconds). Over plain HTTP the header is not sent (browsers ignore it there, and it would only confuse).
- With `FORCE_HTTPS=1`, every plain HTTP request is answered with `308` and a `Location` to the same path on `https://<PUBLIC_HOSTNAME>:<HTTPS_PORT>` (`PUBLIC_HOSTNAME` is a setting, default `localhost`; do not build it from the `Host` header). Without `FORCE_HTTPS`, HTTP works as before so your earlier checks need no change.
- Write in your notes file where TLS would end in production, and why gRPC and the local database are not covered here.

### Done when

Start the server with `TLS_CERT_FILE=cert.pem TLS_KEY_FILE=key.pem`. Run `setup` once it is up.

- [ ] The certificate works without `-k`, over HTTPS the whole API works (`200`, `200`), and a name that is not in the certificate is refused (`000`). Expected: `200`, `200`, `000`:

  ```bash
  curl -s -o /dev/null -w '%{http_code}\n' --cacert cert.pem https://localhost:3443/v1/events
  curl -s -o /dev/null -w '%{http_code}\n' --cacert cert.pem -H "Authorization: Bearer $TOKEN" https://localhost:3443/v1/bookings
  curl -s -o /dev/null -w '%{http_code}\n' --cacert cert.pem --resolve example.test:3443:127.0.0.1 https://example.test:3443/v1/events
  ```
- [ ] The HSTS header is on HTTPS responses (one line shown), not on HTTP (count `0`). Expected: the header line, then `0`:

  ```bash
  curl -si --cacert cert.pem https://localhost:3443/v1/events | grep -i strict-transport-security
  curl -si localhost:3000/v1/events | grep -ci strict-transport-security
  ```
- [ ] TLS 1.2 and 1.3 both verify (two lines with `Verify return code: 0 (ok)`):

  ```bash
  for V in tls1_2 tls1_3; do openssl s_client -connect localhost:3443 -servername localhost -CAfile cert.pem -$V </dev/null 2>&1 | grep 'Verify return code'; done
  ```
- [ ] Restart with `FORCE_HTTPS=1` as well. Plain HTTP now answers `308` with the `Location` below, for `GET` and `POST`, and HTTPS still works (`200`). Expected: `308`, `200`:

  ```bash
  curl -si localhost:3000/v1/events | grep -i -e '^HTTP' -e '^location'
  curl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/auth/login
  curl -s -o /dev/null -w '%{http_code}\n' --cacert cert.pem https://localhost:3443/v1/events
  ```
  The `Location` must be `https://localhost:3443/v1/events`.
