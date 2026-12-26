// Syncs content metadata into the DB, upserting by slug. Re-runnable. Never deletes a row that has learner state (D9):
// stale rows without it are deleted, stale rows with it stay (chapters become unavailable).
// Sources: content/subjects.json, content/categories.json, content/problems.json, content/test-problems.json (optional), the topic tables in .claude/context/curriculum.md (all topics, written or not),
// chapter frontmatter (wins over curriculum.md), content/glossary.json, exercise problem.md frontmatter + tests.json.
// content/weekend/*.md is only validated: the API reads those files directly.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { and, eq, exists, inArray, not, notInArray, sql } from "drizzle-orm";
import { loadExercise } from "judge";
import { CONTENT_DIR, REPO_ROOT, SLUG, WEEKEND_DIR, chapterFile, exerciseDir, readIfExists, splitFrontmatter, weekendFile } from "../server/content";
import { parseGlossary } from "../server/glossary";
import { NEETCODE_150, parseProblems, parseTestProblems } from "../server/problems";
import { parseWeekendFile } from "../server/weekend";
import { db } from "./index";
import { categories, chapterProgress, chapters, exercises, problemProgress, problems, solutionReveals, subjects, submissions, xpEvents } from "./schema";

type Topic = { slug: string; title: string; category: string; order: number; must: boolean };

function check(ok: unknown, where: string, msg: string): asserts ok {
  if (!ok) throw new Error(`${where}: ${msg}`);
}
const isInt = (v: unknown) => Number.isInteger(v) && (v as number) >= 0;
const isStr = (v: unknown) => typeof v === "string" && v.length > 0;

// Missing file = Backend only (the course before subjects existed).
async function readSubjects() {
  const file = join(CONTENT_DIR, "subjects.json");
  const text = await readIfExists(file);
  const list = (text === null ? [{ slug: "backend", title: "Backend", order: 1 }] : JSON.parse(text)) as { slug: string; title: string; order: number }[];
  check(Array.isArray(list), file, "must be an array");
  for (const s of list) check(SLUG.test(s.slug) && isStr(s.title) && isInt(s.order), file, `bad entry ${JSON.stringify(s)}`);
  check(new Set(list.map((s) => s.slug)).size === list.length, file, "duplicate slug");
  return list;
}

async function readCategories(subjectSlugs: Set<string>) {
  const file = join(CONTENT_DIR, "categories.json");
  const list = JSON.parse(await readFile(file, "utf8")) as { subject: string; slug: string; title: string; order: number; topicCount: number; mustCount: number }[];
  check(Array.isArray(list), file, "must be an array");
  for (const c of list) {
    c.subject ??= "backend";
    check(SLUG.test(c.slug) && isStr(c.title) && isInt(c.order) && isInt(c.topicCount) && isInt(c.mustCount), file, `bad entry ${JSON.stringify(c)}`);
    check(subjectSlugs.has(c.subject), file, `${c.slug}: subject "${c.subject}" is not in subjects.json`);
  }
  check(new Set(list.map((c) => c.slug)).size === list.length, file, "duplicate slug");
  return list;
}

// Rows like `| 04 | ★ | Idempotency | idempotency |` (optional extra columns before the slug) under `## 03 Title (`category-slug`, ...)`.
async function readCurriculum(): Promise<Topic[]> {
  const topics: Topic[] = [];
  let category = "";
  for (const line of (await readFile(join(REPO_ROOT, ".claude/context/curriculum.md"), "utf8")).split("\n")) {
    const h = /^## \d+ .*\(`([a-z0-9-]+)`/.exec(line);
    if (h) category = h[1];
    else if (/^#{1,2} /.test(line)) category = ""; // any other H1/H2 (e.g. `# DSA`) ends the table
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    if (!category || cells.length < 4 || !/^\d+$/.test(cells[0])) continue;
    const slug = cells[cells.length - 1];
    check(SLUG.test(slug), "curriculum.md", `bad slug in row: ${line}`);
    topics.push({ slug, title: cells[2].replace(/^\(\?\)\s*/, ""), category, order: Number(cells[0]), must: cells[1] === "★" });
  }
  return topics;
}

async function readChapterFiles(categorySlugs: Set<string>) {
  const out = new Map<string, Topic & { xp: number; summary: string; readingMinutes: number; exercises: string[] }>();
  for (const category of await readdir(join(CONTENT_DIR, "chapters")).catch(() => [])) {
    for (const name of await readdir(join(CONTENT_DIR, "chapters", category))) {
      if (!name.endsWith(".md")) continue;
      const where = `content/chapters/${category}/${name}`;
      const fm = splitFrontmatter(await readFile(chapterFile(category, name.slice(0, -3)), "utf8")).data;
      check(fm.slug === name.slice(0, -3) && SLUG.test(fm.slug as string), where, "slug must equal the filename");
      check(fm.category === category && categorySlugs.has(category), where, "category must equal the directory and exist in categories.json");
      check(isStr(fm.title) && isStr(fm.summary), where, "title and summary are required strings");
      check(isInt(fm.order) && isInt(fm.xp) && isInt(fm.readingMinutes), where, "order, xp, readingMinutes must be integers");
      check(typeof fm.must === "boolean", where, "must must be a boolean");
      check(Array.isArray(fm.exercises) && fm.exercises.every((e) => typeof e === "string"), where, "exercises must be a string array");
      check(!out.has(fm.slug as string), where, "duplicate chapter slug");
      out.set(fm.slug as string, fm as never);
    }
  }
  return out;
}

async function readExerciseDirs(chapterSlugs: Set<string>) {
  const out: { slug: string; title: string; chapter: string; difficulty: string; xp: number }[] = [];
  for (const slug of await readdir(join(CONTENT_DIR, "exercises")).catch(() => [])) {
    const where = `content/exercises/${slug}`;
    const problem = await readIfExists(join(exerciseDir(slug), "problem.md"));
    if (problem === null) continue; // not finished yet
    const fm = splitFrontmatter(problem).data;
    check(fm.slug === slug && SLUG.test(slug), where, "problem.md slug must equal the directory name");
    check(isStr(fm.title), where, "title is required");
    check(chapterSlugs.has(fm.chapter as string), where, `chapter "${fm.chapter}" has no chapter file`);
    check(["easy", "medium", "hard"].includes(fm.difficulty as string) && isInt(fm.xp), where, "difficulty must be easy|medium|hard and xp an integer");
    check((await readIfExists(join(exerciseDir(slug), "starter.js"))) !== null, where, "starter.js is missing");
    await loadExercise(exerciseDir(slug)); // the judge's own tests.json validation
    out.push(fm as never);
  }
  return out;
}

// Returns the Backend topics without a weekend file. A missing directory = every topic is missing.
async function checkWeekendFiles(backendSlugs: string[]) {
  const names = await readdir(WEEKEND_DIR).catch((e) => {
    if (e.code === "ENOENT") return [];
    throw e;
  });
  const found = new Set(names.filter((n) => n.endsWith(".md")).map((n) => n.slice(0, -3)));
  for (const slug of found) {
    check(backendSlugs.includes(slug), `content/weekend/${slug}.md`, "the filename must be a Backend topic slug");
    parseWeekendFile(slug, await readFile(weekendFile(slug), "utf8"));
  }
  return backendSlugs.filter((s) => !found.has(s));
}

async function main() {
  const subs = await readSubjects();
  const cats = await readCategories(new Set(subs.map((s) => s.slug)));
  const catSlugs = new Set(cats.map((c) => c.slug));
  const topics = await readCurriculum();
  const files = await readChapterFiles(catSlugs);
  const exs = await readExerciseDirs(new Set(files.keys()));
  const dsaCats = new Set(cats.filter((c) => c.subject === "dsa").map((c) => c.slug));
  const dsaTopics = topics.filter((t) => dsaCats.has(t.category)).map((t) => t.slug);
  const practice = parseProblems(await readIfExists(join(CONTENT_DIR, "problems.json")), dsaTopics);
  const testText = await readIfExists(join(CONTENT_DIR, "test-problems.json"));
  const testOnly = parseTestProblems(testText, dsaTopics, practice);
  // One upsert for both files, so a slug that moves between them flips test_only (D65).
  const probs = [...practice.map((p) => ({ ...p, testOnly: false })), ...testOnly.map((p) => ({ ...p, testOnly: true }))];
  const glossary = parseGlossary(await readIfExists(join(CONTENT_DIR, "glossary.json")), topics.map((t) => t.slug));
  const backendCats = new Set(cats.filter((c) => c.subject === "backend").map((c) => c.slug));
  const noWeekend = await checkWeekendFiles(topics.filter((t) => backendCats.has(t.category)).map((t) => t.slug));

  // Self-check: curriculum.md and categories.json must agree, so "% done" denominators match the listed topics.
  for (const c of cats) {
    const t = topics.filter((x) => x.category === c.slug);
    check(t.length === c.topicCount && t.filter((x) => x.must).length === c.mustCount, "curriculum.md", `${c.slug}: ${t.length} topics/${t.filter((x) => x.must).length} MUST, categories.json says ${c.topicCount}/${c.mustCount}`);
  }

  const bySlug = new Map(topics.map((t) => [t.slug, { ...t, available: false, xp: t.must ? 20 : 10, summary: null as string | null, readingMinutes: null as number | null }]));
  for (const f of files.values()) {
    bySlug.set(f.slug, { slug: f.slug, title: f.title, category: f.category, order: f.order, must: f.must, available: true, xp: f.xp, summary: f.summary, readingMinutes: f.readingMinutes });
  }
  const chapterRows = [...bySlug.values()];

  await db.transaction(async (tx) => {
    await tx.insert(subjects).values(subs.map((s) => ({ slug: s.slug, title: s.title, position: s.order })))
      .onConflictDoUpdate({ target: subjects.slug, set: { title: sql`excluded.title`, position: sql`excluded.position` } });
    await tx.insert(categories).values(cats.map((c) => ({ subject: c.subject, slug: c.slug, title: c.title, position: c.order, topicCount: c.topicCount, mustCount: c.mustCount })))
      .onConflictDoUpdate({ target: categories.slug, set: { subject: sql`excluded.subject`, title: sql`excluded.title`, position: sql`excluded.position`, topicCount: sql`excluded.topic_count`, mustCount: sql`excluded.must_count` } });

    const ids = new Map(
      (await tx.insert(chapters)
        .values(chapterRows.map((c) => ({ slug: c.slug, title: c.title, category: c.category, isMust: c.must, position: c.order, available: c.available, xp: c.xp, summary: c.summary, readingMinutes: c.readingMinutes, definition: glossary.definitions.get(c.slug) ?? null })))
        .onConflictDoUpdate({
          target: chapters.slug,
          set: { title: sql`excluded.title`, category: sql`excluded.category`, isMust: sql`excluded.is_must`, position: sql`excluded.position`, available: sql`excluded.available`, xp: sql`excluded.xp`, summary: sql`excluded.summary`, readingMinutes: sql`excluded.reading_minutes`, definition: sql`excluded.definition`, updatedAt: sql`now()` },
        })
        .returning({ id: chapters.id, slug: chapters.slug })).map((r) => [r.slug, r.id]),
    );

    if (exs.length) {
      await tx.insert(exercises)
        .values(exs.map((e) => {
          const pos = files.get(e.chapter)!.exercises.indexOf(e.slug);
          return { slug: e.slug, chapterId: ids.get(e.chapter)!, title: e.title, position: pos < 0 ? 1000 : pos, difficulty: e.difficulty, xp: e.xp };
        }))
        .onConflictDoUpdate({ target: exercises.slug, set: { chapterId: sql`excluded.chapter_id`, title: sql`excluded.title`, position: sql`excluded.position`, difficulty: sql`excluded.difficulty`, xp: sql`excluded.xp`, updatedAt: sql`now()` } });
    }

    if (probs.length) {
      await tx.insert(problems)
        .values(probs.map((p) => ({ slug: p.slug, chapterId: ids.get(p.chapter)!, title: p.title, difficulty: p.difficulty, position: p.position, neetcode150: p.neetcode150, testOnly: p.testOnly, xp: p.xp })))
        .onConflictDoUpdate({ target: problems.slug, set: { chapterId: sql`excluded.chapter_id`, title: sql`excluded.title`, difficulty: sql`excluded.difficulty`, position: sql`excluded.position`, neetcode150: sql`excluded.neetcode150`, testOnly: sql`excluded.test_only`, xp: sql`excluded.xp`, updatedAt: sql`now()` } });
    }

    // Stale rows: delete only those without learner state; the FKs (NO ACTION) back this up.
    const pSlugs = probs.map((p) => p.slug);
    const deletedP = await tx.delete(problems).where(and(pSlugs.length ? notInArray(problems.slug, pSlugs) : sql`true`,
      not(exists(tx.select().from(problemProgress).where(eq(problemProgress.problemId, problems.id)))),
      not(exists(tx.select().from(xpEvents).where(eq(xpEvents.problemId, problems.id)))),
    )).returning({ slug: problems.slug });
    const exSlugs = exs.map((e) => e.slug);
    const staleEx = exSlugs.length ? notInArray(exercises.slug, exSlugs) : sql`true`;
    const deletedEx = await tx.delete(exercises).where(and(staleEx,
      not(exists(tx.select().from(submissions).where(eq(submissions.exerciseId, exercises.id)))),
      not(exists(tx.select().from(xpEvents).where(eq(xpEvents.exerciseId, exercises.id)))),
      not(exists(tx.select().from(solutionReveals).where(eq(solutionReveals.exerciseId, exercises.id)))),
    )).returning({ slug: exercises.slug });
    const stale = notInArray(chapters.slug, chapterRows.map((c) => c.slug));
    const deletedCh = await tx.delete(chapters).where(and(stale,
      not(exists(tx.select().from(chapterProgress).where(eq(chapterProgress.chapterId, chapters.id)))),
      not(exists(tx.select().from(xpEvents).where(eq(xpEvents.chapterId, chapters.id)))),
      not(exists(tx.select().from(exercises).where(eq(exercises.chapterId, chapters.id)))),
      not(exists(tx.select().from(problems).where(eq(problems.chapterId, chapters.id)))),
    )).returning({ slug: chapters.slug });
    const kept = await tx.update(chapters).set({ available: false }).where(stale).returning({ slug: chapters.slug });
    await tx.delete(categories).where(not(inArray(categories.slug, [...catSlugs]))); // nothing references categories
    await tx.delete(subjects).where(not(inArray(subjects.slug, subs.map((s) => s.slug)))); // every category's subject is in the file

    console.log(`db:seed: ${subs.length} subjects, ${cats.length} categories, ${chapterRows.length} chapters (${files.size} available), ${exs.length} exercises, ${practice.length} problems (${practice.length ? NEETCODE_150 : 0} NeetCode 150), ${testOnly.length} test-only problems`);
    if (testText === null) console.warn("db:seed: content/test-problems.json is missing: DSA weekend tests only have practice problems");
    if (deletedEx.length || deletedCh.length || deletedP.length) console.log(`db:seed: deleted stale rows without progress: ${[...deletedEx, ...deletedP, ...deletedCh].map((r) => r.slug).join(", ")}`);
    if (glossary.missing.length) console.warn(`db:seed: ${glossary.missing.length} topics have no glossary definition: ${glossary.missing.join(", ")}`);
    if (noWeekend.length) console.warn(`db:seed: ${noWeekend.length} Backend topics have no weekend file: ${noWeekend.join(", ")}`);
    if (kept.length) console.warn(`db:seed: kept stale chapters with progress (now unavailable): ${kept.map((r) => r.slug).join(", ")}`);
  });
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => db.$client.end());
