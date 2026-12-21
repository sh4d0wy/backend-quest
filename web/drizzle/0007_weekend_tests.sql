ALTER TABLE "xp_events" DROP CONSTRAINT "xp_events_userId_reason_chapterId_exerciseId_problemId_unique";--> statement-breakpoint
ALTER TABLE "xp_events" ADD COLUMN "weekend" date;--> statement-breakpoint
ALTER TABLE "xp_events" ADD CONSTRAINT "xp_events_once_unique" UNIQUE NULLS NOT DISTINCT("user_id","reason","chapter_id","exercise_id","problem_id","weekend");