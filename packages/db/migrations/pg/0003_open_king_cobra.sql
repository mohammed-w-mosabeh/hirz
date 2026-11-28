CREATE TABLE "breaches" (
	"id" text PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"provider_key" text NOT NULL,
	"name" text NOT NULL,
	"title" text NOT NULL,
	"domain" text,
	"breach_date" text,
	"added_date" bigint,
	"modified_date" bigint,
	"pwn_count" integer,
	"data_classes" jsonb NOT NULL,
	"flags" jsonb NOT NULL,
	"description" text,
	"synced_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "identities" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"type" text NOT NULL,
	"value_enc" "bytea" NOT NULL,
	"value_bidx" text NOT NULL,
	"label" text,
	"storage" text NOT NULL,
	"monitor" boolean NOT NULL,
	"last_checked_at" bigint,
	"last_check_provider" text,
	"last_check_error" text,
	"verified_at" bigint,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "identity_breaches" (
	"id" text PRIMARY KEY NOT NULL,
	"identity_id" text NOT NULL,
	"breach_id" text NOT NULL,
	"provider" text NOT NULL,
	"first_seen" bigint NOT NULL,
	"status" text NOT NULL,
	"resolved_at" bigint,
	"history" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"dedupe_key" text,
	"payload" jsonb NOT NULL,
	"status" text NOT NULL,
	"run_at" bigint NOT NULL,
	"attempts" integer NOT NULL,
	"max_attempts" integer NOT NULL,
	"last_error" text,
	"locked_at" bigint,
	"locked_by" text,
	"created_at" bigint NOT NULL,
	"finished_at" bigint,
	CONSTRAINT "jobs_dedupe_key_unique" UNIQUE("dedupe_key")
);
--> statement-breakpoint
ALTER TABLE "identities" ADD CONSTRAINT "identities_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_breaches" ADD CONSTRAINT "identity_breaches_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_breaches" ADD CONSTRAINT "identity_breaches_breach_id_breaches_id_fk" FOREIGN KEY ("breach_id") REFERENCES "public"."breaches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "breaches_provider_key_uq" ON "breaches" USING btree ("provider","provider_key");--> statement-breakpoint
CREATE INDEX "breaches_name_idx" ON "breaches" USING btree ("name");--> statement-breakpoint
CREATE INDEX "breaches_domain_idx" ON "breaches" USING btree ("domain");--> statement-breakpoint
CREATE UNIQUE INDEX "identities_user_bidx_uq" ON "identities" USING btree ("user_id","value_bidx");--> statement-breakpoint
CREATE UNIQUE INDEX "identity_breaches_uq" ON "identity_breaches" USING btree ("identity_id","breach_id");--> statement-breakpoint
CREATE INDEX "jobs_due_idx" ON "jobs" USING btree ("status","run_at");