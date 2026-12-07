CREATE TABLE "categories" (
	"slug" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"position" integer NOT NULL,
	"topic_count" integer NOT NULL,
	"must_count" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "chapters" ADD COLUMN "available" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "chapters" ADD COLUMN "xp" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "chapters" ADD COLUMN "summary" text;--> statement-breakpoint
ALTER TABLE "chapters" ADD COLUMN "reading_minutes" integer;--> statement-breakpoint
ALTER TABLE "exercises" ADD COLUMN "difficulty" text NOT NULL;--> statement-breakpoint
ALTER TABLE "exercises" ADD COLUMN "xp" integer NOT NULL;