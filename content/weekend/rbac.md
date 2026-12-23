---
question: "Customers, organizers and admins use the platform, and next quarter you add support staff who may cancel any booking but never see payments. An organizer must see sales only for their own events. How do you model roles and permissions, where do you enforce them, and what happens to a user whose role changes while logged in?"
---

You will add roles and permissions. Read [Role-Based Access Control (RBAC)](/chapters/rbac) first.

### What to build

- Users get a `role`: `customer`, `organizer` or `admin`. The seed adds `olga` and `oscar` (organizers) and `admin` (admin), same email pattern and password as before. Existing seeded users are customers.
- A role table maps each role to permissions, for example `event:create`, `show:create`, `sales:read`, `user:role:set`, `ops:read`. One function `can(user, permission)` answers; a role that is not in the table (or a name like `constructor`) grants nothing. Routes ask for a permission and never compare role names.
- Read the role from the `users` repository on every request, not from the token. A role change then works for tokens that are already issued. Write down the cost in your notes file.
- Enforce: `POST /events` needs `event:create`. `POST /shows` needs `show:create` and the event must be owned by the caller (admin may do any). The sales stream needs `sales:read` and the same ownership rule. Events get an `ownerId`: the creator, and `olga` for seeded events. A missing permission is `403`.
- `PUT /internal/users/{id}/role` with `{ "role" }`, admin only. An unknown role is `422`, an unknown user `404`.
- All of `/internal/...` now needs the `ops:read` permission (admin only). This changes the earlier `/internal/version-usage` check.
- The `check:spec` script must log in as `olga` for `POST /v1/events`.

**How you run earlier checks from now on.** Add two helpers next to `acurl`. Use `ocurl` for `POST /events`, `POST /shows` and the sales stream, and `xcurl` for `/internal/...`:

```bash
ocurl() { curl -H "Authorization: Bearer $(login olga)" "$@"; }
xcurl() { curl -H "Authorization: Bearer $(login admin)" "$@"; }
```

### Done when

- [ ] Alice (a customer) gets `403` on `POST /v1/events`, olga (an organizer) gets `201`. Expected: `403`, `201`:

  ```bash
  acurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/events -H 'content-type: application/json' -d '{"title":"Rbac","category":"movie"}'
  ocurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/events -H 'content-type: application/json' -d '{"title":"Rbac","category":"movie"}'
  ```
- [ ] For an event created by olga, a show by oscar is `403` and by olga `201`. The sales stream is `403` for alice and oscar, and `200` for olga (`-m 2` ends the stream). Expected: `403`, `201`, then `alice 403`, `oscar 403`, `olga 200`:

  ```bash
  EV=$(ocurl -s -X POST localhost:3000/v1/events -H 'content-type: application/json' -d '{"title":"Owned","category":"movie"}' | field id)
  NEWSHOW="{\"eventId\":\"$EV\",\"venueId\":\"$VENUE\",\"startsAt\":\"2026-12-30T10:00:00.000Z\",\"priceCents\":10000}"
  curl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/shows -H "Authorization: Bearer $(login oscar)" -H 'content-type: application/json' -d "$NEWSHOW"
  ocurl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/shows -H 'content-type: application/json' -d "$NEWSHOW"
  for U in alice oscar olga; do curl -s -o /dev/null -w "$U %{http_code}\n" -m 2 -H "Authorization: Bearer $(login $U)" localhost:3000/v1/events/$EV/sales/stream; done
  ```
- [ ] A role change works for a token that is already issued. Expected: `200`, `201`, `200`, `403`, `422`, `403`:

  ```bash
  BOB=$(login bob)
  xcurl -s -o /dev/null -w '%{http_code}\n' -X PUT localhost:3000/internal/users/bob/role -H 'content-type: application/json' -d '{"role":"organizer"}'
  curl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/events -H "Authorization: Bearer $BOB" -H 'content-type: application/json' -d '{"title":"Bob","category":"movie"}'
  xcurl -s -o /dev/null -w '%{http_code}\n' -X PUT localhost:3000/internal/users/bob/role -H 'content-type: application/json' -d '{"role":"customer"}'
  curl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/events -H "Authorization: Bearer $BOB" -H 'content-type: application/json' -d '{"title":"Bob","category":"movie"}'
  xcurl -s -o /dev/null -w '%{http_code}\n' -X PUT localhost:3000/internal/users/bob/role -H 'content-type: application/json' -d '{"role":"toString"}'
  acurl -s -o /dev/null -w '%{http_code}\n' -X PUT localhost:3000/internal/users/bob/role -H 'content-type: application/json' -d '{"role":"organizer"}'
  ```
- [ ] The operator tool needs an admin. Expected: `401`, `403`, `200`:

  ```bash
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/internal/version-usage
  acurl -s -o /dev/null -w '%{http_code}\n' localhost:3000/internal/version-usage
  xcurl -s -o /dev/null -w '%{http_code}\n' localhost:3000/internal/version-usage
  ```
- [ ] A `node --test` table test covers every (role, permission) pair plus an unknown role. A last case adds a role such as `support` to the role table only, and `can` then grants exactly that role's permissions with no other code change.
