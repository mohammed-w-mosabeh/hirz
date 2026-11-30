CREATE TABLE "hibp_domain_results" (
	"domain" text PRIMARY KEY NOT NULL,
	"checked_at" bigint,
	"error" text,
	"aliases" integer NOT NULL,
	"breach_pairs" integer NOT NULL,
	"stealer_pairs" integer NOT NULL,
	"data_enc" "bytea",
	"created_at" bigint NOT NULL
);
