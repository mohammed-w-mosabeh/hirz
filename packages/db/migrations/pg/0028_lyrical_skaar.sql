CREATE TABLE "handle_checks" (
	"identity_id" text PRIMARY KEY NOT NULL,
	"checked_at" bigint NOT NULL,
	"unknown" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "handle_hits" (
	"identity_id" text NOT NULL,
	"site" text NOT NULL,
	"status" text NOT NULL,
	"first_seen" bigint NOT NULL,
	"last_seen" bigint NOT NULL,
	CONSTRAINT "handle_hits_identity_id_site_pk" PRIMARY KEY("identity_id","site")
);
--> statement-breakpoint
ALTER TABLE "handle_checks" ADD CONSTRAINT "handle_checks_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "handle_hits" ADD CONSTRAINT "handle_hits_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;