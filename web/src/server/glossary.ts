// content/glossary.json (contracts.md): { "<topic-slug>": "<one-line definition, at most 200 chars>" }.
// Throws on an unknown slug or a bad value; returns the topics without an entry so the seed can warn.
export function parseGlossary(text: string | null, topicSlugs: string[]) {
  const where = "content/glossary.json";
  const raw: unknown = text === null ? {} : JSON.parse(text); // missing file = {}
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error(`${where}: must be an object`);
  const known = new Set(topicSlugs);
  const definitions = new Map<string, string>();
  for (const [slug, def] of Object.entries(raw)) {
    if (!known.has(slug)) throw new Error(`${where}: "${slug}" is not a curriculum slug`);
    if (typeof def !== "string" || !def.trim() || def.length > 200) throw new Error(`${where}: "${slug}" must be a non-empty string of at most 200 characters`);
    definitions.set(slug, def);
  }
  return { definitions, missing: topicSlugs.filter((s) => !definitions.has(s)) };
}
