CREATE TABLE "infostealer_hits" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"identity_id" text NOT NULL,
	"provider" text NOT NULL,
	"provider_key" text NOT NULL,
	"observed_at" bigint,
	"details_enc" "bytea" NOT NULL,
	"status" text NOT NULL,
	"history" jsonb NOT NULL,
	"first_seen" bigint NOT NULL,
	"last_seen" bigint NOT NULL,
	"changed_at" bigint NOT NULL,
	"resolved_at" bigint
);
--> statement-breakpoint
ALTER TABLE "identities" ADD COLUMN "stealer_checked_at" bigint;--> statement-breakpoint
ALTER TABLE "identities" ADD COLUMN "stealer_check_provider" text;--> statement-breakpoint
ALTER TABLE "identities" ADD COLUMN "stealer_check_error" text;--> statement-breakpoint
ALTER TABLE "infostealer_hits" ADD CONSTRAINT "infostealer_hits_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "infostealer_hits" ADD CONSTRAINT "infostealer_hits_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "infostealer_hits_uq" ON "infostealer_hits" USING btree ("identity_id","provider","provider_key");--> statement-breakpoint
CREATE INDEX "infostealer_hits_user_idx" ON "infostealer_hits" USING btree ("user_id");