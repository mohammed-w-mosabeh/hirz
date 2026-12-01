CREATE TABLE "broker_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"broker_key" text,
	"broker_name" text NOT NULL,
	"website" text,
	"law" text NOT NULL,
	"status" text NOT NULL,
	"sent_at" bigint NOT NULL,
	"follow_up_at" bigint NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "brokers" (
	"key" text PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"name" text NOT NULL,
	"dba" text,
	"website" text,
	"email" text,
	"rights_url" text,
	"country" text,
	"synced_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "broker_requests" ADD CONSTRAINT "broker_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "broker_requests_user_idx" ON "broker_requests" USING btree ("user_id");