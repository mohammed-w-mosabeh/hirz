CREATE TABLE "lookalike_hits" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_type" text NOT NULL,
	"owner_id" text NOT NULL,
	"target" text NOT NULL,
	"candidate" text NOT NULL,
	"technique" text NOT NULL,
	"has_a" boolean NOT NULL,
	"has_mx" boolean NOT NULL,
	"active" boolean NOT NULL,
	"first_seen" bigint NOT NULL,
	"last_seen" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "domains" ADD COLUMN "lookalike_checked_at" bigint;--> statement-breakpoint
CREATE UNIQUE INDEX "lookalike_hits_uq" ON "lookalike_hits" USING btree ("owner_type","owner_id","candidate");