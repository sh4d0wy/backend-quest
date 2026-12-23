---
question: "Two production companies, Acme and Bravo, sell tickets on your platform and must never see each other's events, bookings or sales, but a support admin sees everything. Where does the tenant id come from, where is it enforced so that one forgotten WHERE clause cannot leak data, and what changes when one tenant is 1000 times bigger than the rest?"
---

You will make organizers belong to a tenant, and make the data of one tenant unreachable for another, by design and not by remembering a filter. This is a stretch task and needs the earlier tasks on roles (`rbac`) and on Postgres. Read [Multi-Tenant Architecture](/chapters/multi-tenant-architecture) first.

### What to build

**1. Tenants in the schema.** A new migration `tenants` (take the next free number) adds `users.tenant_id` and `events.tenant_id`, both nullable text. The seed gives `olga` the tenant `acme`, `oscar` the tenant `bravo` and everybody else (customers, `admin`) no tenant. The seed itself sets `events.tenant_id` from the owner of each event, so the seeded events (owned by `olga`) are `acme` (the seed runs after the migrations on a `RESET_DB=1` start, when the tables are still empty). The migration also holds an `UPDATE` that gives every existing event the tenant of its owner, for databases that already contain data. Event creation sets the tenant too: a new event gets the tenant of the user who creates it. A client never chooses its own tenant: a `tenantId` in the body of `POST /v1/events` is refused with `422` as an unknown field by the validation you already have (keep it that way; if your validation lets unknown fields through, ignore this one).

**2. Two organizer routes.** Both need the permission `sales:read` (a customer is `403`, no login is `401`).

- `GET /v1/organizer/events` returns the events of the caller's tenant.
- `GET /v1/organizer/bookings` returns the bookings on shows of events of the caller's tenant.
- `admin` sees all tenants on both routes. A user with `sales:read` who has no tenant and is not an admin gets `403` (a problem document that says so), never an empty list that hides a mistake and never all rows.

Use the same list shape as the other lists of your API.

**3. Tenant-scoped repositories.** Every repository method that reads or changes tenant data is reached through `forTenant(tenantId)`. It returns the repositories with the tenant already applied (every statement has `tenant_id` in its `WHERE`, bookings through their show and event). `forTenant` throws when the tenant id is missing, empty or not a string, so a forgotten value is a loud error and not a query without a filter. Admin uses a separate method with a name that stands out in a code search, for example `forAllTenants()`. The route never builds the tenant filter itself.

Earlier checks do not change. The events of the earlier tasks are all `acme` now, and every answer of the existing routes is the same.

### Done when

Start the server with `RESET_DB=1 node src/app.js` and run `setup` (before creating any event). Create these helpers, `cnt` counts the entries of a list answer and `tcurl` calls as another user:

```bash
cnt() { node -pe "const j=JSON.parse(require('fs').readFileSync(0,'utf8')); (j.items||j).length"; }
tcurl() { U=$1; shift; curl -H "Authorization: Bearer $(login $U)" "$@"; }
```

- [ ] The migration and the seed put the right tenants into the tables, and a client cannot choose one. Oscar tries to create an event for Acme through the body (refused), then creates one normally and it belongs to `bravo`. Expected: `admin:-`, `alice:-`, `bob:-`, `olga:acme`, `oscar:bravo`, `0` (no seeded event is outside `acme`; the check does not depend on how many the seed makes), `422`, `bravo`:

  ```bash
  sql "SELECT id || ':' || coalesce(tenant_id, '-') FROM users ORDER BY id"
  sql "SELECT count(*) FROM events WHERE tenant_id IS DISTINCT FROM 'acme'"
  tcurl oscar -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3000/v1/events -H 'content-type: application/json' -d '{"title":"Bravo Show","category":"movie","tenantId":"acme"}'
  tcurl oscar -s -o /dev/null -X POST localhost:3000/v1/events -H 'content-type: application/json' -d '{"title":"Bravo Show","category":"movie"}'
  sql "SELECT tenant_id FROM events WHERE title='Bravo Show'"
  ```
- [ ] Each organizer sees only their own events, and admin sees all. Expected: `same` (olga sees exactly the `acme` events of the database), `1`, `Bravo Show`, `same` (admin sees all events):

  ```bash
  [ "$(tcurl olga -s localhost:3000/v1/organizer/events | cnt)" = "$(sql "SELECT count(*) FROM events WHERE tenant_id='acme'")" ] && echo same
  tcurl oscar -s localhost:3000/v1/organizer/events | cnt
  tcurl oscar -s localhost:3000/v1/organizer/events | node -pe "const j=JSON.parse(require('fs').readFileSync(0,'utf8')); (j.items||j)[0].title"
  [ "$(tcurl admin -s localhost:3000/v1/organizer/events | cnt)" = "$(sql "SELECT count(*) FROM events")" ] && echo same
  ```
- [ ] Bookings follow the same rule. Alice books a seat on a show of a seeded (Acme) event: olga sees one booking, oscar none, admin one. Expected: `1`, `0`, `1`:

  ```bash
  acurl -s -o /dev/null -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"A1\"]}"
  tcurl olga -s localhost:3000/v1/organizer/bookings | cnt
  tcurl oscar -s localhost:3000/v1/organizer/bookings | cnt
  tcurl admin -s localhost:3000/v1/organizer/bookings | cnt
  ```
- [ ] A customer is refused, no login is refused, and an organizer without a tenant is refused (not an empty list, not everything and not a `500`). Make bob an organizer for this check with `PUT /internal/users/bob/role`. Then a `node --test` file `test/tenants.test.js` proves `forTenant` throws for `undefined`, `null`, `''` and `42`, and that two tenants asking the same repository method for the same id get the row and `null` (use the in-memory repositories). Try it by hand too: delete the tenant filter from one repository method and see which check above fails first. Write in your notes file what you would change if one tenant became 1000 times bigger than the others (a separate schema or database for that tenant, and why). Expected: `403`, `401`, `403`, `403`, `# fail 0`:

  ```bash
  tcurl alice -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/organizer/events
  curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/organizer/events
  xcurl -s -o /dev/null -X PUT localhost:3000/internal/users/bob/role -H 'content-type: application/json' -d '{"role":"organizer"}'
  tcurl bob -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/organizer/events
  tcurl bob -s -o /dev/null -w '%{http_code}\n' localhost:3000/v1/organizer/bookings
  node --test --test-reporter=tap test/tenants.test.js 2>&1 | grep -E '^# fail'
  ```
