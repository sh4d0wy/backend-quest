---
question: "Customers get a printable ticket page and stay logged in on the web through a cookie. An organizer types an event title containing HTML, and an attacker's page tries to book seats using a victim's cookie. Explain both attacks and every defence layer you would add, and say why API calls with a bearer header are not open to CSRF."
---

You will add a ticket page that shows user text, and a cookie login for browsers. Both are classic attack targets. Read [XSS & CSRF](/chapters/xss-csrf) first. Only attack your own platform.

### What to build

- `GET /bookings/{id}/ticket` returns an HTML page with the event title, the description, the start time, the seats and the status. It follows the booking rules of the first auth task (login needed, other users get `404`). Build the HTML with a plain template string, and escape every value (`& < > " '`) in one small function.
- The ticket response has `Content-Type: text/html; charset=utf-8`, `Content-Security-Policy: default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` and `Cache-Control: private, no-store`. Every response of the platform, JSON too, has `X-Content-Type-Options: nosniff`.
- Cookie login: `POST /auth/login` with `"cookie": true` in the body returns only `{ "ok": true }`: no access token, no refresh token (no refresh family is started either), because anything in the body can be read by page scripts. It sets a cookie `session=<access token>` with `HttpOnly`, `SameSite=Lax`, `Path=/` and `Max-Age` equal to the token lifetime, plus `Secure` when the request came over HTTPS (the TLS task). `POST /auth/logout` clears it. The login check accepts `Authorization: Bearer` first, otherwise the `session` cookie.
- CSRF defence for cookie logins: when a request is authenticated by the cookie and its method is not `GET`, `HEAD` or `OPTIONS`, the `Origin` header must be in the setting `ALLOWED_ORIGINS` (a list, default `http://localhost:3000`). A missing or other `Origin` returns `403` and changes nothing. Requests authenticated with the `Authorization` header skip this check, because a browser never adds that header by itself.
- Write in your notes file why `SameSite=Lax` alone is not enough here (think of `localhost:4000` and `localhost:3000`, and of older browsers), and why your JSON-only endpoints (`415` on forms) already help.

### Done when

Run these on a freshly started server (with the TLS settings of the previous task for the last check), after `setup`. Use seats that are free.

- [ ] An event titled `<script>alert(1)</script>` shows up escaped on the ticket (the grep prints the escaped title, then `0` raw `<script`), with the security headers, and bob gets `404`. Expected: `0`, `404`:

  ```bash
  EV=$(ocurl -s -X POST localhost:3000/v1/events -H 'content-type: application/json' -d '{"title":"<script>alert(1)</script>","category":"movie","description":"a & b"}' | field id)
  NS=$(ocurl -s -X POST localhost:3000/v1/shows -H 'content-type: application/json' -d "{\"eventId\":\"$EV\",\"venueId\":\"$VENUE\",\"startsAt\":\"2026-12-30T10:00:00.000Z\",\"priceCents\":10000}" | field id)
  BK=$(acurl -s -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$NS\",\"seatIds\":[\"A1\"]}" | field id)
  curl -si -H "Authorization: Bearer $TOKEN" localhost:3000/v1/bookings/$BK/ticket
  curl -s -H "Authorization: Bearer $TOKEN" localhost:3000/v1/bookings/$BK/ticket | grep -c '<script'
  curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $(login bob)" localhost:3000/v1/bookings/$BK/ticket
  ```
- [ ] JSON responses have `X-Content-Type-Options: nosniff` too:

  ```bash
  curl -si localhost:3000/v1/events | grep -i x-content-type-options
  ```
- [ ] The cookie login sets an `HttpOnly`, `SameSite=Lax` cookie and the body has neither `token` nor `refreshToken`. The cookie works for reads (`200`, `200`). Expected: `200`, `200`:

  ```bash
  rm -f jar
  curl -si -c jar localhost:3000/auth/login -H 'content-type: application/json' -d "{\"email\":\"alice@example.com\",\"password\":\"$SEED_PASSWORD\",\"cookie\":true}"
  curl -s -o /dev/null -w '%{http_code}\n' -b jar localhost:3000/v1/bookings
  curl -s -o /dev/null -w '%{http_code}\n' -b jar localhost:3000/v1/bookings/$BK/ticket
  ```
- [ ] CSRF: an evil origin and a missing origin return `403` and hold nothing (the seat stays `available`), the allowed origin returns `201`, and a bearer token ignores the origin (`201`, another free seat). Expected: `403`, `403`, `available`, `201`, `201`:

  ```bash
  BODY="{\"showId\":\"$SHOW\",\"seatIds\":[\"D1\"]}"
  curl -s -o /dev/null -w '%{http_code}\n' -b jar -X POST localhost:3000/v1/bookings -H 'Origin: http://evil.example' -H 'content-type: application/json' -d "$BODY"
  curl -s -o /dev/null -w '%{http_code}\n' -b jar -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "$BODY"
  curl -s localhost:3000/v1/shows/$SHOW/seats | grep -o '"id":"D1"[^}]*'
  curl -s -o /dev/null -w '%{http_code}\n' -b jar -X POST localhost:3000/v1/bookings -H 'Origin: http://localhost:3000' -H 'content-type: application/json' -d "$BODY"
  curl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/bookings -H "Authorization: Bearer $TOKEN" -H 'Origin: http://evil.example' -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"D2\"]}"
  ```
  If your venue has no row `D`, use another free seat.
- [ ] Over HTTPS the cookie also has `Secure`:

  ```bash
  curl -si --cacert cert.pem https://localhost:3443/auth/login -H 'content-type: application/json' -d "{\"email\":\"alice@example.com\",\"password\":\"$SEED_PASSWORD\",\"cookie\":true}" | grep -i '^set-cookie'
  ```
