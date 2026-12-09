CREATE TABLE "leetcode_account" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"username" text,
	"synced_at" timestamp with time zone,
	"last_error" text
);
--> statement-breakpoint
CREATE TABLE "problem_progress" (
	"problem_id" integer PRIMARY KEY NOT NULL,
	"done_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "problems" (
	"id" serial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"chapter_id" integer NOT NULL,
	"title" text NOT NULL,
	"difficulty" text NOT NULL,
	"position" integer NOT NULL,
	"neetcode150" boolean DEFAULT false NOT NULL,
	"xp" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "problems_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "subjects" (
	"slug" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"position" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "xp_events" DROP CONSTRAINT "xp_events_reason_chapterId_exerciseId_unique";--> statement-breakpoint
ALTER TABLE "categories" ADD COLUMN "subject" text DEFAULT 'backend' NOT NULL;--> statement-breakpoint
ALTER TABLE "xp_events" ADD COLUMN "problem_id" integer;--> statement-breakpoint
ALTER TABLE "problem_progress" ADD CONSTRAINT "problem_progress_problem_id_problems_id_fk" FOREIGN KEY ("problem_id") REFERENCES "public"."problems"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "problems" ADD CONSTRAINT "problems_chapter_id_chapters_id_fk" FOREIGN KEY ("chapter_id") REFERENCES "public"."chapters"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "problems_chapter_id_index" ON "problems" USING btree ("chapter_id");--> statement-breakpoint
ALTER TABLE "xp_events" ADD CONSTRAINT "xp_events_problem_id_problems_id_fk" FOREIGN KEY ("problem_id") REFERENCES "public"."problems"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "xp_events" ADD CONSTRAINT "xp_events_reason_chapterId_exerciseId_problemId_unique" UNIQUE NULLS NOT DISTINCT("reason","chapter_id","exercise_id","problem_id");