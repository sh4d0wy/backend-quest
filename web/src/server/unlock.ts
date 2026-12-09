// Pure (no DB import) so node:test can load it without DATABASE_URL.
export type CourseRow = { id: number; read: boolean; subject: string };

/** Rows = every chapter (written or not) in course order. Unlocked = read, or the first unread one of its subject (the frontier, D20, D26). */
export function unlockedChapterIds(rows: CourseRow[]) {
  const unlocked = new Set<number>();
  const frontierSeen = new Set<string>();
  for (const r of rows) {
    if (r.read) unlocked.add(r.id);
    else if (!frontierSeen.has(r.subject)) {
      unlocked.add(r.id);
      frontierSeen.add(r.subject);
    }
  }
  return unlocked;
}
