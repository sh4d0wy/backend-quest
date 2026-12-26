// content/problems.json (contracts.md): [{ slug, title, difficulty, chapter, neetcode150 }] in course order; content/test-problems.json the same minus neetcode150.
// Pure (no DB import) so node:test can load it. Missing file = no problems.
import { SLUG } from "./content";

export const PROBLEM_XP = { easy: 10, medium: 20, hard: 30 } as const;
export type Difficulty = keyof typeof PROBLEM_XP;
export const NEETCODE_150 = 150;

export const problemUrl = (slug: string) => `https://leetcode.com/problems/${slug}/`;

/** Throws on a bad entry; position = order within its chapter in file order. */
export function parseProblems(text: string | null, dsaTopicSlugs: string[]) {
  if (text === null) return [];
  const out = parseList(text, dsaTopicSlugs, "content/problems.json", true);
  const nc = out.filter((p) => p.neetcode150).length;
  if (nc !== NEETCODE_150) throw new Error(`content/problems.json: ${nc} entries have neetcode150: true, expected exactly ${NEETCODE_150}`);
  return out;
}

/**
 * content/test-problems.json (D65): same fields minus neetcode150; null = no file. Fails on a slug that is also a practice problem.
 * position continues after the chapter's practice problems, so the pool lists them after those.
 */
export function parseTestProblems(text: string | null, dsaTopicSlugs: string[], practice: { slug: string; chapter: string }[]) {
  const where = "content/test-problems.json";
  const out = parseList(text, dsaTopicSlugs, where, false);
  const practiceSlugs = new Set(practice.map((p) => p.slug));
  const clash = out.find((p) => practiceSlugs.has(p.slug));
  if (clash) throw new Error(`${where}: "${clash.slug}" is also in content/problems.json`);
  const offset = new Map<string, number>();
  for (const p of practice) offset.set(p.chapter, (offset.get(p.chapter) ?? 0) + 1);
  return out.map((p) => ({ ...p, position: p.position + (offset.get(p.chapter) ?? 0) }));
}

function parseList(text: string | null, dsaTopicSlugs: string[], where: string, withNc: boolean) {
  if (text === null) return [];
  const raw: unknown = JSON.parse(text);
  if (!Array.isArray(raw)) throw new Error(`${where}: must be an array`);
  const topics = new Set(dsaTopicSlugs);
  const seen = new Set<string>();
  const perChapter = new Map<string, number>();
  return raw.map((p: Record<string, unknown>, i) => {
    const at = `${where}[${i}]`;
    if (typeof p !== "object" || p === null) throw new Error(`${at}: must be an object`);
    const { slug, title, difficulty, chapter, neetcode150 } = p;
    if (typeof slug !== "string" || !SLUG.test(slug)) throw new Error(`${at}: bad slug ${JSON.stringify(slug)}`);
    if (seen.has(slug)) throw new Error(`${at}: duplicate slug "${slug}"`);
    seen.add(slug);
    if (typeof title !== "string" || !title.trim()) throw new Error(`${at} (${slug}): title is required`);
    if (typeof chapter !== "string" || !topics.has(chapter)) throw new Error(`${at} (${slug}): chapter "${chapter}" is not a topic of a dsa category`);
    if (typeof difficulty !== "string" || !(difficulty in PROBLEM_XP)) throw new Error(`${at} (${slug}): difficulty must be easy|medium|hard`);
    if (withNc && typeof neetcode150 !== "boolean") throw new Error(`${at} (${slug}): neetcode150 must be a boolean`);
    const position = perChapter.get(chapter) ?? 0;
    perChapter.set(chapter, position + 1);
    return { slug, title, chapter, difficulty: difficulty as Difficulty, neetcode150: withNc && neetcode150 === true, xp: PROBLEM_XP[difficulty as Difficulty], position };
  });
}
