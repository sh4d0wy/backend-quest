// Column names are camelCase here and snake_case in Postgres (casing: "snake_case" in drizzle.config.ts and ./index.ts).
// User-state FKs use the default ON DELETE NO ACTION on purpose: a content re-seed must never silently delete progress.
import { boolean, date, index, integer, jsonb, pgTable, serial, text, timestamp, unique } from "drizzle-orm/pg-core";
import type { JudgeResult } from "judge";

const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();

// Synced from content/categories.json.
export const categories = pgTable("categories", {
  slug: text().primaryKey(),
  title: text().notNull(),
  position: integer().notNull(), // course order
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
  reason: text().notNull(), // e.g. chapter_read, exercise_solved
  chapterId: integer().references(() => chapters.id),
  exerciseId: integer().references(() => exercises.id),
  createdAt: createdAt(),
}, (t) => [
  // XP is awarded at most once per (reason, source), even under concurrent requests.
  unique().on(t.reason, t.chapterId, t.exerciseId).nullsNotDistinct(),
]);
