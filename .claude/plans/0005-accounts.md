# Plan 0005: Accounts (Better Auth) + per-user progress

## Context
The app is single-learner: progress lives in 7 tables with no owner (`chapter_progress`, `problem_progress`, `submissions`, `xp_events`, `activity_days`, `study_plan`, `leetcode_account`; the last two are single rows with id = 1). The user wants accounts so that each person has their own history. User choices: **Better Auth** (free, self-hosted, stores users in our Postgres through Drizzle, so docker compose self-host (D24) keeps working). Sign-in by **email + password, Google OAuth and GitHub OAuth**. Existing single-user progress is **deleted** by the migration.

## Approach

### 1. Backend agent (schema, auth server, API scoping)
- `pnpm -F web add better-auth`.
- **`web/src/server/auth.ts`**: `betterAuth({ database: drizzleAdapter(db, { provider: "pg", schema }), emailAndPassword: { enabled: true }, socialProviders: {...}, plugins: [nextCookies()] })`. Google and GitHub are added only when their `*_CLIENT_ID`/`*_CLIENT_SECRET` env vars are set, so the app runs with no OAuth apps registered. Export a `requireUserId(req)` helper: `auth.api.getSession({ headers: req.headers })`, which throws `ApiError(401, "unauthorized")` when there is no session.
- **`web/src/app/api/auth/[...all]/route.ts`**: `export const { GET, POST } = toNextJsHandler(auth)`.
- **Schema (`web/src/db/schema.ts`)**: add Better Auth's `user`, `session`, `account`, `verification` tables (generate them with `@better-auth/cli generate` or write them by hand from its docs), then add `userId: text().notNull().references(() => user.id, { onDelete: "cascade" })` to every progress table:
  - `chapter_progress` PK → (user_id, chapter_id); `problem_progress` PK → (user_id, problem_id); `activity_days` PK → (user_id, day)
  - `leetcode_account`, `study_plan`: drop `id`, PK = user_id
  - `submissions`: index → (user_id, exercise_id, created_at)
  - `xp_events` unique → (user_id, reason, chapter_id, exercise_id, problem_id) nulls not distinct
- **Migration** `0005_accounts.sql` via `pnpm -F web db:generate`, then edit it by hand so it starts with `TRUNCATE chapter_progress, problem_progress, submissions, xp_events, activity_days, study_plan, leetcode_account;`, which lets the NOT NULL columns apply. If drizzle-kit asks whether `id` was renamed to `user_id`, answer "create new column".
- **`web/src/server/http.ts`**: add `"unauthorized"` to `ApiError` codes. `route()` resolves the user once and passes it in: `fn(req, ctx, userId)`. Every route uses `route()` (the auth handler and `content-assets` don't), so every API route becomes authenticated.
- **Thread `userId` through** (an extra argument, no new abstraction):
  - `server/queries.ts`: `solvedExerciseIds`, `courseChapters`, `assertUnlocked`, `problemsOf`. The left joins on progress add `and(eq(x.userId, userId))` in the join condition, so un-done rows still show.
  - `server/xp.ts` `awardXp(tx, userId, …)`, which inserts `userId` into `xp_events` and `activity_days`.
  - `server/leetcode-sync.ts`: replace `ACCOUNT = eq(id, 1)` with `eq(leetcodeAccount.userId, userId)`; the upsert targets `userId`.
  - Routes: `stats`, `plan` (GET/PUT), `chapters`, `chapters/[slug]`, `chapters/[slug]/read`, `exercises/[slug]` (solved + `lastCode` are filtered by the user), `exercises/[slug]/submissions`, `problems/[slug]/done`, `categories/[slug]/problems`, `leetcode`, `leetcode/sync`. Every insert sets `userId`, and every select or delete on a progress table filters by it.
- `.env.example` and `docker-compose.yml` app service: `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL=http://localhost:3000`, plus optional `GOOGLE_CLIENT_ID/SECRET` and `GITHUB_CLIENT_ID/SECRET` (empty, with a comment giving the callback URL `{BETTER_AUTH_URL}/api/auth/callback/{google|github}`).
- `contracts.md`: every endpoint needs a session (401 `unauthorized`), the `/api/auth/*` endpoints (Better Auth), and the schema summary changes. `decisions.md`: D35 (Better Auth, user_id on every progress table, cascade on user delete, old data wiped).

### 2. Frontend agent (starts after backend, against the updated contracts.md)
- **`web/src/proxy.ts`** (Next 16 renamed middleware to proxy: see `node_modules/next/dist/docs/messages/middleware-to-proxy.md`): a page request with no session cookie (`getSessionCookie` from `better-auth/cookies`) is redirected to `/login`. The matcher skips `/api`, `/login`, `_next` and static files. This is only a UX redirect; the 401 from the API is the real check.
- **`web/src/components/auth-client.ts`**: `createAuthClient()` from `better-auth/react`.
- **`web/src/app/login/page.tsx`** (outside `(site)`, so no header): a server component reads the env and passes `{ google, github }` booleans to a client form. The form has sign in / sign up tabs (name for sign up, email, password) using `authClient.signIn.email` / `signUp.email`, plus "Continue with Google/GitHub" buttons (`authClient.signIn.social`) shown only when that provider is enabled. On success it goes to `/dashboard`. It uses the existing quest.css look.
- **Header** (`(site)/layout.tsx`): a small `UserMenu` client component (`authClient.useSession()`) showing the user's name and a Sign out button (`signOut` → `/login`, then clear the SWR cache).
- The shared SWR fetcher: on a 401 response, send the browser to `/login`.

### 3. Coordinator
Add both tasks to `progress.md`, delegate backend and then frontend, and commit after each task (D6).

## Verification
1. `pnpm db:up && pnpm -F web db:migrate && pnpm -F web db:seed`; `pnpm -F web lint && pnpm -F web build && pnpm -F web test` (the existing pure tests stay green).
2. `curl localhost:3000/api/stats` returns 401 `unauthorized`.
3. Isolation: sign up user A and user B (curl `POST /api/auth/sign-up/email` with a cookie jar, or the UI). A marks a chapter read and submits an exercise. B's `/api/stats` and `/api/chapters` show 0 XP, nothing read, and the first chapter unlocked only. A's show the progress.
4. In the browser: `/dashboard` while logged out redirects to `/login`; sign up, read a chapter, sign out, sign in again and the progress is still there. Google and GitHub buttons appear only when their env vars are set (testing a real OAuth round trip needs registered OAuth apps).
