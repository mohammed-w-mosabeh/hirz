CREATE TABLE "findings" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_type" text NOT NULL,
	"owner_id" text NOT NULL,
	"pillar" text NOT NULL,
	"kind" text NOT NULL,
	"severity" integer NOT NULL,
	"tier" text NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" text NOT NULL,
	"details_json" jsonb NOT NULL,
	"status" text NOT NULL,
	"resolved_by" text,
	"facts_at" bigint NOT NULL,
	"first_seen" bigint NOT NULL,
	"last_seen" bigint NOT NULL,
	"resolved_at" bigint,
	"snoozed_until" bigint
);
--> statement-breakpoint
CREATE TABLE "score_snapshots" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_type" text NOT NULL,
	"owner_id" text NOT NULL,
	"date" text NOT NULL,
	"total" integer,
	"coverage" integer NOT NULL,
	"pillars_json" jsonb NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tasks" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"finding_id" text NOT NULL,
	"kind" text NOT NULL,
	"effort_minutes" integer NOT NULL,
	"risk_reduction" integer NOT NULL,
	"week_start" text NOT NULL,
	"rolled_over" boolean NOT NULL,
	"status" text NOT NULL,
	"completed_at" bigint,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_finding_id_findings_id_fk" FOREIGN KEY ("finding_id") REFERENCES "public"."findings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "findings_subject_uq" ON "findings" USING btree ("owner_type","owner_id","kind","subject_type","subject_id");--> statement-breakpoint
CREATE INDEX "findings_owner_status_idx" ON "findings" USING btree ("owner_type","owner_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "score_snapshots_uq" ON "score_snapshots" USING btree ("owner_type","owner_id","date");--> statement-breakpoint
CREATE INDEX "tasks_user_week_idx" ON "tasks" USING btree ("user_id","week_start");