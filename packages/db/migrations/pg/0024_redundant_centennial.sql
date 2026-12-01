CREATE TABLE "endpoints" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"agent_id" text,
	"source" text NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"os" text NOT NULL,
	"os_version" text,
	"posture" jsonb NOT NULL,
	"reviewed_at" bigint,
	"last_seen" bigint,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "endpoints" ADD CONSTRAINT "endpoints_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "endpoints_user_idx" ON "endpoints" USING btree ("user_id");