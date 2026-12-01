CREATE TABLE "domains" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_type" text NOT NULL,
	"owner_id" text NOT NULL,
	"name" text NOT NULL,
	"dkim_selectors" jsonb NOT NULL,
	"subdomains" jsonb NOT NULL,
	"checks_json" jsonb,
	"last_checked_at" bigint,
	"expires_at" bigint,
	"cert_expires_at" bigint,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "domains_owner_name_uq" ON "domains" USING btree ("owner_type","owner_id","name");