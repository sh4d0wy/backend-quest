# Plan 0006: Weekend tests + reviewer agent

## Context
The learner reads chapters all week but nothing makes them combine the topics. The user wants a **weekend test**: a backend + system design challenge every weekend, built from the topics covered up to Saturday, as a project that grows as new topics are covered. It is **only a question on the site**: the learner builds it on their own machine. Ticking it done gives XP.

The user also wants a **reviewer agent** (Opus, high effort) that checks every agent's work, sends back fixes, and is the only one that commits.

## Is it possible? Yes
- `chapter_progress.read_at` already records when each chapter was covered, so each weekend's test can be worked out per user. No AI call and no scheduled job are needed.
- Backend chapters unlock strictly in order, so a task can safely build on every earlier topic.
- Nothing runs on the site, so the judge is not touched.
- The real work is content: one small project task for each of the 129 Backend topics.

## Part 1: Reviewer agent (first, so it reviews Part 2)

**New `.claude/agents/reviewer.md`**: `model: opus`, `effort: high`. Flow for each finished task:
1. Read the task, `contracts.md`, the diff and the code connected to it.
2. Check **workability** (does what the task and contract say; runs the relevant lint, tests, build and seed), **reliability** (errors, edge cases, races, user isolation, data loss) and **efficiency** (queries, repeated work, needless code).
3. **Problems found:** add `- [ ] [reviewer -> <agent>] file:line, problem, required fix` under a new `## Reviews` section in `progress.md`, and commit nothing. The coordinator resumes the owning agent to fix them, then the reviewer checks again.
4. **Pass:** tick its items and commit that task's files by explicit path (never `git add -A`), using the agent's done-summary as the message. It never pushes.

It never fixes code itself. Only one reviewer runs at a time, so commits can't collide.

**Rule changes**
- `.claude/CLAUDE.md`: rule 6 becomes "Only the `reviewer` agent commits. No other agent, and not the main session, ever runs `git commit`." Add: an agent fixes its open `## Reviews` items before starting its next task. Add `reviewer` to the agents table.
- `backend.md`, `frontend.md`, `judge.md`, `content.md`: one line each with the same two rules.
- `decisions.md`: D47, supersedes D6. `README.md`: mention the reviewer.

This is a written rule, as requested, not a technical block.

## Part 2: Weekend tests

### What the learner sees
**One project for the whole course: a ticket booking platform** (BookMyShow/IRCTC style). Seat locking, payments, live seat maps, traffic spikes, queues and sharding all fit it naturally.

A new `/weekend` page, with a "Weekend test" nav link, shows the project brief and then the tests, newest first. Each test has:
- **Build:** one feature for each topic covered that week. MUST topics are required, the others are stretch goals. Everything built earlier must keep working.
- **System design:** 5 questions about the same platform, rotating through *all* topics covered so far, so old topics come back.
- **Mark done: +100 XP**, once per weekend. It counts for the streak and, like marking a chapter read, can't be undone.

### Rules (new decision D48)
- A week runs Sunday to Saturday in the streak timezone (D15). The test opens on Saturday and includes chapters read that Saturday; Sunday's reading goes to the next test.
- Before Saturday the page shows "Next test: Saturday 26 Dec, N topics so far".
- A week with no new chapters still gets a test, with questions only. Tests start from the first week with a chapter read, so past weeks appear too.
- Backend subject only.

### Content (agent: content)
- `content/weekend-project.md`: the brief (goal, Node.js stack, setup, ground rules).
- `content/weekend/<topic-slug>.md`, one per Backend topic (129). Frontmatter: `question` (the system design question). Body: the feature in Markdown, ending with a "Done when" checklist. No solutions.
- Each task takes about 30–60 minutes and uses only topics up to its own. Storage starts **in memory behind a repository interface**, because databases are only the third category; `data-modeling-schema-design` moves it to Postgres.
- The 17 system-design topics get a short design document plus one small slice to build where it fits.
- Write in course order, one category per batch, so early weekends work first.

### Backend (agent: backend)
- `web/src/db/schema.ts` + migration `0007`: add a nullable `weekend` date to `xp_events` and to its unique constraint. That row is also the "done" record, so no new table.
- `web/src/server/xp.ts`: `awardXp` accepts reason `weekend_done` and `weekend`.
- New `web/src/server/weekend.ts`, pure like `plan.ts`: groups chapters into weekends and picks the questions. Reuses `dayNumber` (`streak.ts`) and `addDays` (`plan.ts`). Unit test beside it.
- `GET /api/weekend`: brief, next test, all open tests. Uses `courseChapters()`, `dayOf()`, `readIfExists()` and `splitFrontmatter()`.
- `POST /api/weekend/<saturday>/done`: returns `{ xpAwarded }`, 0 on a repeat, 404 if that weekend isn't an open test for this user.
- `web/src/db/seed.ts`: validates the weekend files; fails on an unknown slug or missing question, warns on a missing topic.
- `contracts.md`: endpoints, column and file format, written **first** so the other agents can work from it.

### Frontend (agent: frontend, after backend)
- `web/src/app/(site)/weekend/page.tsx` and `web/src/components/WeekendTest.tsx`, using the existing `Markdown`, `ui.tsx` parts and SWR fetcher. Older tests are collapsed.
- `NavLinks.tsx`: the link. `api.ts`: the types. After a tick, refresh `/api/weekend` and `/api/stats`.

## Order
1. Reviewer agent, rules, contracts, D47/D48; save this plan as `0006-weekend-tests.md`. If the new agent isn't picked up, restart the session. The reviewer makes this first commit.
2. Backend, and content's brief + first category (`api-design`), in parallel; review and commit each.
3. Frontend; review and commit.
4. The remaining 9 content categories, each reviewed and committed.

## Verification
1. `pnpm -F web lint`, `test`, `build`, then `db:migrate` and `db:seed` on the dev database.
2. Unit tests: Saturday and Sunday boundaries, an empty week, first week, year change, and that a past test's topics and questions don't change when later chapters are read.
3. With two throwaway users and backdated `read_at` rows: each sees only their own tests; ticking gives 100 XP, then 0; a future or invalid date gives 404. Delete the users afterwards.
4. In Chrome: open `/weekend`, tick a test, see the XP rise in the header, no console errors.
5. Reviewer: give it a diff with a planted bug. It must log the problem under `## Reviews` and not commit, then commit once fixed.

## Not included
Grading or running the project, code upload, unticking, notifications, DSA or AI Engineering tests, and a hook that blocks commits.
