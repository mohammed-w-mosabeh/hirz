CREATE TABLE "accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"household_id" text,
	"domain" text NOT NULL,
	"label" text NOT NULL,
	"identity_id" text,
	"username_bidx" text,
	"tier" text NOT NULL,
	"tier_source" text NOT NULL,
	"twofa_methods" jsonb NOT NULL,
	"twofa_phone_id" text,
	"sms_fallback" boolean NOT NULL,
	"recovery" jsonb NOT NULL,
	"status" text NOT NULL,
	"last_reviewed_at" bigint,
	"notes_enc" "bytea",
	"source" text NOT NULL,
	"edited" boolean NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "site_datasets" (
	"id" text PRIMARY KEY NOT NULL,
	"dataset" text NOT NULL,
	"domain" text NOT NULL,
	"data" jsonb NOT NULL,
	"synced_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_twofa_phone_id_identities_id_fk" FOREIGN KEY ("twofa_phone_id") REFERENCES "public"."identities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "accounts_user_idx" ON "accounts" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_user_domain_bidx_uq" ON "accounts" USING btree ("user_id","domain","username_bidx");--> statement-breakpoint
CREATE UNIQUE INDEX "site_datasets_uq" ON "site_datasets" USING btree ("dataset","domain");