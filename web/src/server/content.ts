import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "yaml";

// web/ is the cwd for next dev/build/start and the db:* scripts.
export const REPO_ROOT = join(process.cwd(), "..");
export const CONTENT_DIR = join(REPO_ROOT, "content");

export const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export const chapterFile = (category: string, slug: string) => join(CONTENT_DIR, "chapters", category, `${slug}.md`);
export const WEEKEND_DIR = join(CONTENT_DIR, "weekend");
export const weekendFile = (slug: string) => join(WEEKEND_DIR, `${slug}.md`);
export const exerciseDir = (slug: string) => join(CONTENT_DIR, "exercises", slug);

export async function readIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

export function splitFrontmatter(text: string): { data: Record<string, unknown>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/.exec(text);
  if (!m) throw new Error("missing YAML frontmatter");
  return { data: parse(m[1]) ?? {}, body: text.slice(m[0].length) };
}
