CREATE TABLE "legacy_contacts" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"email_enc" "bytea" NOT NULL,
	"locale" text NOT NULL,
	"verified_at" bigint,
	"code_hash" text,
	"code_expires_at" bigint,
	"code_attempts" integer NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "legacy_settings" (
	"user_id" text PRIMARY KEY NOT NULL,
	"enabled" boolean NOT NULL,
	"inactivity_days" integer NOT NULL,
	"note_enc" "bytea",
	"warnings" jsonb,
	"released_at" bigint,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "legacy_contacts" ADD CONSTRAINT "legacy_contacts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_settings" ADD CONSTRAINT "legacy_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "legacy_contacts_user_idx" ON "legacy_contacts" USING btree ("user_id");