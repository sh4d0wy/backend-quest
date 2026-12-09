// Column names are camelCase here and snake_case in Postgres (casing: "snake_case" in drizzle.config.ts and ./index.ts).
// User-state FKs use the default ON DELETE NO ACTION on purpose: a content re-seed must never silently delete progress.
import { boolean, date, index, integer, jsonb, pgTable, serial, text, timestamp, unique } from "drizzle-orm/pg-core";
import type { JudgeResult } from "judge";

const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();

// Synced from content/subjects.json.
export const subjects = pgTable("subjects", {
  slug: text().primaryKey(),
  title: text().notNull(),
  position: integer().notNull(),
});

// Synced from content/categories.json.
export const categories = pgTable("categories", {
  slug: text().primaryKey(),
  subject: text().notNull().default("backend"), // = subjects.slug (no FK, like chapters.category)
  title: text().notNull(),
  position: integer().notNull(), // course order within the subject
  topicCount: integer().notNull(),
  mustCount: integer().notNull(),
});

// One row per curriculum topic; available = its chapter file exists (frontmatter fields are null until then).
export const chapters = pgTable("chapters", {
  id: serial().primaryKey(),
  slug: text().notNull().unique(),
  title: text().notNull(),
  category: text().notNull(),
  isMust: boolean().notNull().default(false),
  position: integer().notNull(), // order within its category
  available: boolean().notNull().default(false),
  xp: integer().notNull(),
  summary: text(),
  readingMinutes: integer(),
  definition: text(), // one-line glossary entry from content/glossary.json
  createdAt: createdAt(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const exercises = pgTable("exercises", {
  id: serial().primaryKey(),
  slug: text().notNull().unique(),
  chapterId: integer().notNull().references(() => chapters.id),
  title: text().notNull(),
  position: integer().notNull(), // order within its chapter
  difficulty: text().notNull(), // easy | medium | hard
  xp: integer().notNull(),
  createdAt: createdAt(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (t) => [index().on(t.chapterId)]);

// DSA LeetCode problems, synced from content/problems.json; slug = LeetCode titleSlug.
export const problems = pgTable("problems", {
  id: serial().primaryKey(),
  slug: text().notNull().unique(),
  chapterId: integer().notNull().references(() => chapters.id),
  title: text().notNull(),
  difficulty: text().notNull(), // easy | medium | hard
  position: integer().notNull(), // order within its chapter = file order
  neetcode150: boolean().notNull().default(false),
  xp: integer().notNull(),
  createdAt: createdAt(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (t) => [index().on(t.chapterId)]);

// One row per problem currently marked done; unmarking deletes it (the XP stays in xp_events).
export const problemProgress = pgTable("problem_progress", {
  problemId: integer().primaryKey().references(() => problems.id),
  doneAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

// Single row (id = 1): the learner's linked LeetCode username. No credentials.
export const leetcodeAccount = pgTable("leetcode_account", {
  id: integer().primaryKey().default(1),
  username: text(),
  syncedAt: timestamp({ withTimezone: true }),
  lastError: text(),
});

// The 90-day plan's day 1 (D32); single row, no row = not started.
export const studyPlan = pgTable("study_plan", {
  id: integer().primaryKey().default(1),
  startDay: date().notNull(),
});

// Single learner: one row per chapter marked read.
export const chapterProgress = pgTable("chapter_progress", {
  chapterId: integer().primaryKey().references(() => chapters.id),
  readAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

// Row is inserted before judging (verdict null = pending) so the code survives a judge crash.
export const submissions = pgTable("submissions", {
  id: serial().primaryKey(),
  exerciseId: integer().notNull().references(() => exercises.id),
  code: text().notNull(),
  verdict: text(), // overall: AC | WA | TLE | MLE | RE | CE; null while pending
  results: jsonb().$type<JudgeResult>(), // the whole JudgeResult; null while pending
  createdAt: createdAt(),
  judgedAt: timestamp({ withTimezone: true }),
}, (t) => [index().on(t.exerciseId, t.createdAt)]);

// One row per calendar day with any activity; streaks are runs of consecutive days.
export const activityDays = pgTable("activity_days", {
  day: date().primaryKey(),
  createdAt: createdAt(),
});

export const xpEvents = pgTable("xp_events", {
  id: serial().primaryKey(),
  amount: integer().notNull(),
  reason: text().notNull(), // chapter_read | exercise_solved | problem_done
  chapterId: integer().references(() => chapters.id),
  exerciseId: integer().references(() => exercises.id),
  problemId: integer().references(() => problems.id),
  createdAt: createdAt(),
}, (t) => [
  // XP is awarded at most once per (reason, source), even under concurrent requests.
  unique().on(t.reason, t.chapterId, t.exerciseId, t.problemId).nullsNotDistinct(),
]);
