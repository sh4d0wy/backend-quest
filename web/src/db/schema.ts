// Column names are camelCase here and snake_case in Postgres (casing: "snake_case" in drizzle.config.ts and ./index.ts).
// FKs to content tables use the default ON DELETE NO ACTION on purpose: a content re-seed must never silently delete progress.
// Every progress table has user_id -> user ON DELETE CASCADE (D35): deleting an account deletes its history.
import { boolean, date, index, integer, jsonb, pgTable, primaryKey, serial, text, timestamp, unique } from "drizzle-orm/pg-core";
import type { JudgeResult } from "judge";

const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp({ withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date());

// Better Auth tables (better-auth 1.7 core schema; the drizzle adapter finds them by export name and property name).
export const user = pgTable("user", {
  id: text().primaryKey(),
  name: text().notNull(),
  email: text().notNull().unique(),
  emailVerified: boolean().notNull().default(false),
  image: text(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const session = pgTable("session", {
  id: text().primaryKey(),
  expiresAt: timestamp({ withTimezone: true }).notNull(),
  token: text().notNull().unique(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  ipAddress: text(),
  userAgent: text(),
  userId: text().notNull().references(() => user.id, { onDelete: "cascade" }),
}, (t) => [index().on(t.userId)]);

export const account = pgTable("account", {
  id: text().primaryKey(),
  accountId: text().notNull(),
  providerId: text().notNull(),
  userId: text().notNull().references(() => user.id, { onDelete: "cascade" }),
  accessToken: text(),
  refreshToken: text(),
  idToken: text(),
  accessTokenExpiresAt: timestamp({ withTimezone: true }),
  refreshTokenExpiresAt: timestamp({ withTimezone: true }),
  scope: text(),
  password: text(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index().on(t.userId)]);

export const verification = pgTable("verification", {
  id: text().primaryKey(),
  identifier: text().notNull(),
  value: text().notNull(),
  expiresAt: timestamp({ withTimezone: true }).notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index().on(t.identifier)]);

const userId = () => text().notNull().references(() => user.id, { onDelete: "cascade" });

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
  userId: userId(),
  problemId: integer().notNull().references(() => problems.id),
  doneAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.problemId] })]);

// One row per user: their linked LeetCode username. No credentials.
export const leetcodeAccount = pgTable("leetcode_account", {
  userId: userId().primaryKey(),
  username: text(),
  syncedAt: timestamp({ withTimezone: true }),
  lastError: text(),
});

// The 90-day plan's day 1 (D32); one row per user, no row = not started.
export const studyPlan = pgTable("study_plan", {
  userId: userId().primaryKey(),
  startDay: date().notNull(),
});

// One row per (user, chapter marked read).
export const chapterProgress = pgTable("chapter_progress", {
  userId: userId(),
  chapterId: integer().notNull().references(() => chapters.id),
  readAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.chapterId] })]);

// Row is inserted before judging (verdict null = pending) so the code survives a judge crash.
export const submissions = pgTable("submissions", {
  id: serial().primaryKey(),
  userId: userId(),
  exerciseId: integer().notNull().references(() => exercises.id),
  code: text().notNull(),
  verdict: text(), // overall: AC | WA | TLE | MLE | RE | CE; null while pending
  results: jsonb().$type<JudgeResult>(), // the whole JudgeResult; null while pending
  createdAt: createdAt(),
  judgedAt: timestamp({ withTimezone: true }),
}, (t) => [index().on(t.userId, t.exerciseId, t.createdAt)]);

// One row per exercise whose solution.js the user revealed (D38): its submissions are refused from then on.
export const solutionReveals = pgTable("solution_reveals", {
  userId: userId(),
  exerciseId: integer().notNull().references(() => exercises.id),
  revealedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.exerciseId] })]);

// One row per calendar day with any activity; streaks are runs of consecutive days.
export const activityDays = pgTable("activity_days", {
  userId: userId(),
  day: date().notNull(),
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.userId, t.day] })]);

export const xpEvents = pgTable("xp_events", {
  id: serial().primaryKey(),
  userId: userId(),
  amount: integer().notNull(),
  reason: text().notNull(), // chapter_read | exercise_solved | problem_done | weekend_done
  chapterId: integer().references(() => chapters.id),
  exerciseId: integer().references(() => exercises.id),
  problemId: integer().references(() => problems.id),
  weekend: date(), // weekend_done only: the test's Saturday; this row is also the test's "done" record (D48)
  createdAt: createdAt(),
}, (t) => [
  // XP is awarded at most once per (user, reason, source), even under concurrent requests.
  // Named by hand: the generated name would exceed Postgres' 63 characters.
  unique("xp_events_once_unique").on(t.userId, t.reason, t.chapterId, t.exerciseId, t.problemId, t.weekend).nullsNotDistinct(),
]);
