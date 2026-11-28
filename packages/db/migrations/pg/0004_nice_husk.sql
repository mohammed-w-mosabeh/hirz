CREATE TABLE "client_secret_wraps" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"credential_id" text,
	"salt" text,
	"wrapped" text NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vault_entries" (
	"id" text PRIMARY KEY NOT NULL,
	"import_id" text NOT NULL,
	"user_id" text NOT NULL,
	"account_id" text,
	"domain" text,
	"username_bidx" text,
	"strength" integer,
	"crack_bucket" text,
	"length_bucket" text,
	"pwned_count" integer,
	"reuse_group" text,
	"household_reuse_tag" text,
	"url_insecure" boolean NOT NULL,
	"has_totp" boolean NOT NULL,
	"has_passkey" boolean NOT NULL,
	"pw_modified_at" bigint
);
--> statement-breakpoint
CREATE TABLE "vault_imports" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"source_type" text NOT NULL,
	"via" text NOT NULL,
	"imported_at" bigint NOT NULL,
	"entry_count" integer NOT NULL,
	"summary_json" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "client_secret_wraps" ADD CONSTRAINT "client_secret_wraps_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vault_entries" ADD CONSTRAINT "vault_entries_import_id_vault_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."vault_imports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vault_entries" ADD CONSTRAINT "vault_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vault_imports" ADD CONSTRAINT "vault_imports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cs_wraps_user_cred_uq" ON "client_secret_wraps" USING btree ("user_id","credential_id");--> statement-breakpoint
CREATE INDEX "vault_entries_import_idx" ON "vault_entries" USING btree ("import_id");--> statement-breakpoint
CREATE INDEX "vault_entries_user_reuse_idx" ON "vault_entries" USING btree ("user_id","reuse_group");--> statement-breakpoint
CREATE INDEX "vault_imports_user_idx" ON "vault_imports" USING btree ("user_id","imported_at");