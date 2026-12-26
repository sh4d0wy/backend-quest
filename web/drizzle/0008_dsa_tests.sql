CREATE TABLE "dsa_test_attempts" (
	"user_id" text NOT NULL,
	"saturday" date NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"problems" jsonb NOT NULL,
	"checked_at" timestamp with time zone,
	"last_error" text,
	"finished_at" timestamp with time zone,
	CONSTRAINT "dsa_test_attempts_user_id_saturday_pk" PRIMARY KEY("user_id","saturday")
);
--> statement-breakpoint
ALTER TABLE "dsa_test_attempts" ADD CONSTRAINT "dsa_test_attempts_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "dsa_test_attempts_one_running" ON "dsa_test_attempts" USING btree ("user_id") WHERE "dsa_test_attempts"."finished_at" is null;