---
question: "You get 45 minutes and the sentence 'design a ticket booking platform'. In what order do you work, which numbers do you ask for before you draw anything, and how do you know which part of the design is the hard one?"
---

You will write the design of the whole platform as a short document, in a fixed shape, and add a small script that refuses an incomplete document. Read [System Design Interview Framework](/chapters/system-design-interview-framework) first.

Every later system design task writes one document in `docs/design/` with the same headings, and builds one small slice of that design in the project. This task builds the frame they all use.

### What to build

**1. The checker.** Create `scripts/check-design-doc.js` with the code below. It is a fixture: checking headings is not what this topic teaches, so copy it as it is.

```js
const fs = require('node:fs');
const HEADINGS = ['Requirements', 'Estimation', 'API', 'Data model', 'Architecture', 'Bottlenecks', 'Trade-offs'];
const FENCE = '`'.repeat(3);

const args = process.argv.slice(2);
const at = args.indexOf('--mention');
const mention = at >= 0 ? args.splice(at, 2)[1].split(',') : [];
const file = args[0];
let text;
try { text = fs.readFileSync(file, 'utf8'); } catch { console.error(`cannot read ${file}`); process.exit(2); }

text = text.replace(/<!--[\s\S]*?-->/g, '');
const sections = {};
let current = null, fenced = false;
for (const line of text.split('\n')) {
  if (line.startsWith(FENCE)) fenced = !fenced;
  const m = !fenced && /^## (.+?)\s*$/.exec(line);
  if (m) { current = m[1]; sections[current] = ''; } else if (current) sections[current] += line + '\n';
}

const errors = [];
for (const h of HEADINGS) {
  if (!(h in sections)) errors.push(`missing heading: ## ${h}`);
  else if (!sections[h].trim()) errors.push(`empty section: ## ${h}`);
}
if (sections.Estimation?.trim() && !/\d/.test(sections.Estimation)) errors.push('Estimation has no number');
if (sections.Architecture?.trim() && !new RegExp(`${FENCE}mermaid\\n\\s*\\S[\\s\\S]*?${FENCE}`).test(sections.Architecture)) errors.push('Architecture has no mermaid diagram');
for (const w of mention) if (!text.toLowerCase().includes(w.trim().toLowerCase())) errors.push(`never mentions: ${w.trim()}`);

if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
console.log('ok');
```

It prints `ok` and exits `0` when the document has all seven `##` headings with text under each, a number in `## Estimation` and a Mermaid diagram in `## Architecture`. Otherwise it prints one line per problem and exits `1`. `--mention a,b` also fails when the document never contains the words `a` or `b` (any case). Comments (`<!-- ... -->`) do not count as text.

**2. The template.** Write `docs/design/template.md`: a title line, then the seven headings in this order: `## Requirements`, `## Estimation`, `## API`, `## Data model`, `## Architecture`, `## Bottlenecks`, `## Trade-offs`. Under each heading put only an HTML comment with the questions that section must answer (for example under Estimation: users, requests per second at peak, storage per year, bandwidth). An empty template must fail the checker.

**3. The document.** Copy the template to `docs/design/ticketing.md` and fill it in for the whole platform, in the order of the framework: requirements first (what is in and out of scope, which one property you refuse to give up: here, two people never get the same seat), then numbers, API, data model, one Mermaid diagram of the components that exist in your project today, the bottlenecks (name the hot spot and what you do about it) and the trade-offs you took (what you gave up and why). It is not a chapter: about one page.

Earlier checks do not change.

### Done when

Run the checks in this order from the project folder. No server is needed.

- [ ] The unfilled template is refused with one `empty section` line per heading, and the exit code is `1`. Expected: seven lines `empty section: ## <heading>` (Requirements, Estimation, API, Data model, Architecture, Bottlenecks, Trade-offs), then `exit 1`:

  ```bash
  node scripts/check-design-doc.js docs/design/template.md 2>&1; echo "exit $?"
  ```
- [ ] A document that lacks a diagram, or whose Estimation has no number, is refused. Expected, in this order: `Estimation has no number`, `Architecture has no mermaid diagram`, `exit 1`:

  ```bash
  mkdir -p out && printf '## Requirements\nx\n## Estimation\nmany\n## API\nx\n## Data model\nx\n## Architecture\nboxes\n## Bottlenecks\nx\n## Trade-offs\nx\n' > out/bad-design.md
  node scripts/check-design-doc.js out/bad-design.md 2>&1; echo "exit $?"
  ```
- [ ] Your platform document passes. Expected: `ok`:

  ```bash
  node scripts/check-design-doc.js docs/design/ticketing.md --mention seat,hold,peak,idempot
  ```
- [ ] Your document is a design, not a list of buzzwords: print the first number of your Estimation section and the first line of your Bottlenecks section, and read them aloud as if to an interviewer. Expected: a line with a number such as `1000` or `35k`, then one sentence that names the hot spot (the same seat wanted by many people):

  ```bash
  awk '/^## Estimation/{f=1;next} /^## /{f=0} f&&NF' docs/design/ticketing.md | grep -m1 '[0-9]'
  awk '/^## Bottlenecks/{f=1;next} /^## /{f=0} f&&NF' docs/design/ticketing.md | head -1
  ```
