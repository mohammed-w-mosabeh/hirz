CREATE TABLE "cli_devices" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"enroll_hash" text,
	"enroll_expires_at" bigint,
	"token_hash" text,
	"created_at" bigint NOT NULL,
	"enrolled_at" bigint,
	"last_seen_at" bigint,
	CONSTRAINT "cli_devices_enroll_hash_unique" UNIQUE("enroll_hash"),
	CONSTRAINT "cli_devices_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "cli_devices" ADD CONSTRAINT "cli_devices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cli_devices_user_idx" ON "cli_devices" USING btree ("user_id");