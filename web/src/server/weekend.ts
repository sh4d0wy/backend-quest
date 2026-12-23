// Pure (no DB import) so node:test can load it without DATABASE_URL. The weekend test rule (D48, contracts.md "Weekend tests").
import { splitFrontmatter } from "./content";
import { addDays } from "./plan";
import { dayNumber } from "./streak";

export const WEEKEND_XP = 100;
const QUESTIONS = 5;

export type WeekendFile = { question: string; markdown: string };
/** A read Backend chapter; readDay = its day (YYYY-MM-DD, D15 zone). */
export type WeekendTopic = { slug: string; title: string; must: boolean; readAt: Date; readDay: string };

/** Throws on an invalid content/weekend/<slug>.md. Shared by the seed and the API. */
export function parseWeekendFile(slug: string, text: string): WeekendFile {
  const where = `content/weekend/${slug}.md`;
  let file: ReturnType<typeof splitFrontmatter>;
  try {
    file = splitFrontmatter(text);
  } catch (e) {
    throw new Error(`${where}: ${(e as Error).message}`);
  }
  const { question } = file.data;
  if (typeof question !== "string" || !question.trim() || question.length > 400) throw new Error(`${where}: question must be a non-empty string of at most 400 characters`);
  if (!file.body.trim()) throw new Error(`${where}: the body is empty`);
  return { question, markdown: file.body };
}

/** The first Saturday on or after the day. Day number 0 (1970-01-01) is a Thursday. */
export const saturdayOf = (day: string) => addDays(day, 6 - ((dayNumber(day) + 4) % 7));

/** The Saturdays of the user's open tests, oldest first: every one from the first read chapter's week up to today. */
export function openSaturdays(readDays: string[], today: string) {
  const out: string[] = [];
  if (!readDays.length) return out;
  const first = readDays.reduce((a, b) => (a < b ? a : b));
  for (let s = saturdayOf(first); s <= today; s = addDays(s, 7)) out.push(s);
  return out;
}

/** read = the user's read Backend chapters in course order; files = parsed weekend files by slug; done = Saturdays marked done. */
export function buildWeekend(today: string, read: WeekendTopic[], files: Map<string, WeekendFile>, done: Set<string>) {
  const topics = read.flatMap((t) => {
    const file = files.get(t.slug);
    return file ? [{ ...t, ...file, saturday: saturdayOf(t.readDay) }] : [];
  });
  const byReadAt = topics.toSorted((a, b) => a.readAt.getTime() - b.readAt.getTime()); // stable: ties stay in course order
  const next = saturdayOf(addDays(today, 1));
  return {
    next: { saturday: next, topics: read.filter((t) => saturdayOf(t.readDay) === next).length },
    tests: openSaturdays(read.map((t) => t.readDay), today).map((saturday, i) => {
      const pool = byReadAt.filter((t) => t.saturday <= saturday);
      return {
        n: i + 1, saturday, done: done.has(saturday), xp: WEEKEND_XP,
        tasks: topics.filter((t) => t.saturday === saturday).map(({ slug, title, must, markdown }) => ({ slug, title, must, markdown })),
        questions: Array.from({ length: Math.min(QUESTIONS, pool.length) }, (_, k) => {
          const { slug, title, question } = pool[(QUESTIONS * i + k) % pool.length];
          return { slug, title, question };
        }),
      };
    }).reverse(),
  };
}
