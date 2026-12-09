// content/problems.json (contracts.md): [{ slug, title, difficulty, chapter, neetcode150 }] in course order.
// Pure (no DB import) so node:test can load it. Missing file = no problems.
import { SLUG } from "./content";

export const PROBLEM_XP = { easy: 10, medium: 20, hard: 30 } as const;
export type Difficulty = keyof typeof PROBLEM_XP;
export const NEETCODE_150 = 150;

export const problemUrl = (slug: string) => `https://leetcode.com/problems/${slug}/`;

/** Throws on a bad entry; position = order within its chapter in file order. */
export function parseProblems(text: string | null, dsaTopicSlugs: string[]) {
  const where = "content/problems.json";
  if (text === null) return [];
  const raw: unknown = JSON.parse(text);
  if (!Array.isArray(raw)) throw new Error(`${where}: must be an array`);
  const topics = new Set(dsaTopicSlugs);
  const seen = new Set<string>();
  const perChapter = new Map<string, number>();
  const out = raw.map((p: Record<string, unknown>, i) => {
    const at = `${where}[${i}]`;
    if (typeof p !== "object" || p === null) throw new Error(`${at}: must be an object`);
    const { slug, title, difficulty, chapter, neetcode150 } = p;
    if (typeof slug !== "string" || !SLUG.test(slug)) throw new Error(`${at}: bad slug ${JSON.stringify(slug)}`);
    if (seen.has(slug)) throw new Error(`${at}: duplicate slug "${slug}"`);
    seen.add(slug);
    if (typeof title !== "string" || !title.trim()) throw new Error(`${at} (${slug}): title is required`);
    if (typeof chapter !== "string" || !topics.has(chapter)) throw new Error(`${at} (${slug}): chapter "${chapter}" is not a topic of a dsa category`);
    if (typeof difficulty !== "string" || !(difficulty in PROBLEM_XP)) throw new Error(`${at} (${slug}): difficulty must be easy|medium|hard`);
    if (typeof neetcode150 !== "boolean") throw new Error(`${at} (${slug}): neetcode150 must be a boolean`);
    const position = perChapter.get(chapter) ?? 0;
    perChapter.set(chapter, position + 1);
    return { slug, title, chapter, difficulty: difficulty as Difficulty, neetcode150, xp: PROBLEM_XP[difficulty as Difficulty], position };
  });
  const nc = out.filter((p) => p.neetcode150).length;
  if (nc !== NEETCODE_150) throw new Error(`${where}: ${nc} entries have neetcode150: true, expected exactly ${NEETCODE_150}`);
  return out;
}
