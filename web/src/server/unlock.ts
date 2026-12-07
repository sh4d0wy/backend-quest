// Pure (no DB import) so node:test can load it without DATABASE_URL.
export type CourseRow = { id: number; read: boolean };

/** Rows = every chapter (written or not) in course order. Unlocked = read, or the first unread one (the frontier, D19). */
export function unlockedChapterIds(rows: CourseRow[]) {
  const unlocked = new Set<number>();
  let frontierSeen = false;
  for (const r of rows) {
    if (r.read) unlocked.add(r.id);
    else if (!frontierSeen) {
      unlocked.add(r.id);
      frontierSeen = true;
    }
  }
  return unlocked;
}
