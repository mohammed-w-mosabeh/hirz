CREATE TABLE "provider_settings" (
	"provider" text PRIMARY KEY NOT NULL,
	"enabled" boolean NOT NULL,
	"api_key_enc" "bytea",
	"rate_limit" jsonb,
	"last_used_at" bigint,
	"last_error" text,
	"updated_at" bigint NOT NULL,
	"updated_by" text
);
