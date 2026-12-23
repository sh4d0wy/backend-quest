---
question: "A new engineer adds a SQL query to a route handler 'just this once', and a year later nobody can change the database without touching HTTP code. What are the layers of this backend, which way may dependencies point, how do you enforce it automatically so reviews do not have to, and when do layers stop helping?"
---

You will turn the layers of the project (routes, services, repositories) from a habit into a rule that a script checks. This is a stretch task and needs the earlier task `monolith-vs-microservices`. Read [Layered Architecture](/chapters/layered-architecture) first.

### What to build

**`scripts/check-layers.js` and `npm run check:layers`.** The layers are folders under `src/`, from top to bottom:

| Layer | Folder | May import |
|-------|--------|------------|
| routes | `src/routes/` | services, and files outside the layers (see below) |
| services | `src/services/` | repositories, `src/domain/` if it exists, files outside the layers |
| repositories | `src/repositories/` (every folder below it, `memory` and `pg`) | itself, files outside the layers |
| domain | `src/domain/` (may not exist yet) | itself only |

Rules:

- A file may import its own layer (same folder tree), and the layer right below it as the table says. Importing upward (a repository importing a service, a service importing a route) is forbidden. Skipping a layer is forbidden too: a route does not import a repository.
- Files under `src/` that are in no layer folder (`config.js`, logging, the payments client, `events.js`, ...) are shared. Any layer may import them, but a shared file may not import a layered file.
- `src/app.js` is the composition root. It builds repositories, services and routes and is exempt from every rule.
- The script finds `import ... from`, `import "x"`, `import("x")` and `require("x")` of relative paths. Packages and `node:` modules are ignored.
- It exits `0` when everything is fine and `1` otherwise, and prints one line per violation: `<file>:<line> <layer> imports <layer> (<specifier>)`.

Run it on your code now. The first run may report real violations (a route that reads data directly, a repository that calls a service, a shared helper that imports a service); a codebase that already follows the table reports none. Fix each one in the code, by moving the logic to the right layer or passing what is needed in as an argument. Do not edit the script until it is green. Earlier checks do not change, and neither does a single answer of the API.

### Done when

The checks create small throwaway files, run the script, and delete them. The first three need at least one file in each of the folders `src/routes`, `src/services` and `src/repositories` (the commands pick the first one they find).

- [ ] The real code passes. Expected: `0`:

  ```bash
  npm run check:layers --silent >/dev/null; echo $?
  ```
- [ ] A repository that imports a service upward is caught in all three import forms, one line for each, and the line names the file. Expected: `1`, `3`:

  ```bash
  SVC=$(find src/services -name '*.js' | sort | head -1)
  REL=$(node -p "require('path').relative('src/repositories', process.argv[1])" "$SVC")
  printf 'import "%s";\nimport("%s");\nrequire("%s");\n' "$REL" "$REL" "$REL" > src/repositories/zz-up.js
  npm run check:layers --silent >/tmp/layers1.txt 2>&1; echo $?
  grep -c zz-up.js /tmp/layers1.txt
  rm src/repositories/zz-up.js
  ```
- [ ] A route that skips the services and imports a repository is caught and named. Expected: `1`, `1`:

  ```bash
  REPO=$(find src/repositories -name '*.js' | sort | head -1)
  REL=$(node -p "require('path').relative('src/routes', process.argv[1])" "$REPO")
  printf 'import "%s";\n' "$REL" > src/routes/zz-skip.js
  npm run check:layers --silent >/tmp/layers2.txt 2>&1; echo $?
  grep -c zz-skip.js /tmp/layers2.txt
  rm src/routes/zz-skip.js
  ```
- [ ] A shared file may not import a service, but a route may import a shared file. Expected: `1`, `0`:

  ```bash
  SVC=$(find src/services -name '*.js' | sort | head -1)
  REL=$(node -p "require('path').relative('src', process.argv[1])" "$SVC")
  printf 'import "./%s";\n' "$REL" > src/zz-shared.js
  npm run check:layers --silent >/dev/null 2>&1; echo $?
  rm src/zz-shared.js
  printf 'export const x = 1;\n' > src/zz-shared.js
  printf 'import "../zz-shared.js";\n' > src/routes/zz-ok.js
  npm run check:layers --silent >/dev/null 2>&1; echo $?
  rm src/zz-shared.js src/routes/zz-ok.js
  ```
- [ ] The script passes again at the end: nothing was left behind. Then write in your notes file one case where the layer rule got in your way (a query that three services share, a report that joins everything) and how you solved it without breaking the rule. Expected: `0`:

  ```bash
  npm run check:layers --silent >/dev/null; echo $?
  ```
