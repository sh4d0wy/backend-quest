---
question: "The booking platform is one deployable and 30 engineers will work in it. How do you stop it from turning into a ball of mud without paying for microservices? What is a module boundary here, who may import what, how do you enforce it so it cannot rot, and which module would you split out first when you must?"
---

You will draw module boundaries inside the monolith, without moving a single file, and write a script that fails the build when someone crosses one. This is a stretch task and needs the earlier task `monolith-vs-microservices`. Read [Modular Monolith](/chapters/modular-monolith) first.

### What to build

**1. `src/modules.json`.** Four modules, named exactly `catalog`, `booking`, `identity` and `platform`:

```json
{ "modules": { "catalog": { "files": [], "public": [], "dependsOn": ["platform"] } } }
```

The example shows the shape for one module. For each module:

- `files`: the paths (relative to the repository root, no folders, no globs) of the files that belong to it. Every `.js` file under `src/` except `src/app.js` (the composition root, exempt from every rule) belongs to exactly one module.
- `public`: the subset of `files` that other modules may import. Everything else is private to the module. Each module has at least one private file.
- `dependsOn`: the modules this one may import from. `platform` (config, logging, errors, the database pool) may depend on nobody. The graph of `dependsOn` has no cycle.

Decide for yourself where each file goes. Repositories and services of events, shows, venues and seats are `catalog`, bookings and the pay flow are `booking`, users, tokens and roles are `identity`. A file's `import`, `import()` and `require()` of a relative path decide what it depends on.

**2. `scripts/check-boundaries.js` and `npm run check:boundaries`.** It reads `src/modules.json`, or the file given as `--modules <file>`, and exits `0` when everything is fine and `1` otherwise. For each problem it prints one line that names the file (like `src/routes/events.js:3 catalog imports src/services/bookings.js (booking): not public`). It fails on:

- an import from another module's private file;
- an import from a module that is not listed in `dependsOn`;
- a cycle in `dependsOn` (the message contains the word `cycle`);
- a file under `src/` that belongs to no module, or to two (the message names the file).

Fix what the script reports in your code (move a file between modules, add a `public` entry, add a `dependsOn`, or turn a private import into a call through a public file). Do not weaken the rules until they pass.

Earlier checks do not change. From now on, every task that adds a `.js` file under `src/` also lists it in `modules.json`, so `npm run check:boundaries` keeps passing (the check below fails on an unlisted file).

### Done when

Run the checks on your repository. The script must pass on your real code, and fail on each kind of damage. The damaged copies are written to a temporary folder, so your own `modules.json` is never touched:

```bash
T=$(mktemp -d)
```

- [ ] The real code passes. Expected: `0`:

  ```bash
  npm run check:boundaries --silent >/dev/null; echo $?
  ```
- [ ] With every `public` list emptied, every cross-module import is reported, and the output names files under `src/`. Expected: `1`, then a number above zero (printed as `true`):

  ```bash
  node -e "const m=require('./src/modules.json'); for (const k in m.modules) m.modules[k].public=[]; require('fs').writeFileSync('$T/no-public.json', JSON.stringify(m))"
  node scripts/check-boundaries.js --modules $T/no-public.json >$T/out1.txt 2>&1; echo $?
  node -pe "require('fs').readFileSync('$T/out1.txt','utf8').split('\n').filter(l=>l.includes('src/')).length > 0"
  ```
- [ ] With every `dependsOn` emptied, the imports between modules are reported as not allowed, and a cycle between two modules is named. Expected: `1`, `true`, `1`, `true`:

  ```bash
  node -e "const m=require('./src/modules.json'); for (const k in m.modules) m.modules[k].dependsOn=[]; require('fs').writeFileSync('$T/no-deps.json', JSON.stringify(m))"
  node scripts/check-boundaries.js --modules $T/no-deps.json >$T/out2.txt 2>&1; echo $?
  node -pe "require('fs').readFileSync('$T/out2.txt','utf8').split('\n').filter(l=>l.includes('src/')).length > 0"
  node -e "const m=require('./src/modules.json'); m.modules.catalog.dependsOn=['booking']; m.modules.booking.dependsOn=['catalog']; require('fs').writeFileSync('$T/cycle.json', JSON.stringify(m))"
  node scripts/check-boundaries.js --modules $T/cycle.json >$T/out3.txt 2>&1; echo $?
  node -pe "/cycle/i.test(require('fs').readFileSync('$T/out3.txt','utf8'))"
  ```
- [ ] A new file that no module lists is caught and named, and the check passes again when the file is gone. Expected: `1`, `1`, `0`:

  ```bash
  echo 'export const x = 1;' > src/zz-orphan.js
  npm run check:boundaries --silent >$T/out4.txt 2>&1; echo $?
  grep -c zz-orphan $T/out4.txt
  rm src/zz-orphan.js
  npm run check:boundaries --silent >/dev/null; echo $?
  ```

  Then write in your notes file which module you would extract first and which rule would break first if you did.
