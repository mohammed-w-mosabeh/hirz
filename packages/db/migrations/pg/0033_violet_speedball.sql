CREATE TABLE "assist_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"household_id" text NOT NULL,
	"admin_id" text NOT NULL,
	"member_id" text NOT NULL,
	"status" text NOT NULL,
	"created_at" bigint NOT NULL,
	"accepted_at" bigint,
	"expires_at" bigint NOT NULL,
	"ended_at" bigint
);
--> statement-breakpoint
ALTER TABLE "assist_sessions" ADD CONSTRAINT "assist_sessions_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assist_sessions" ADD CONSTRAINT "assist_sessions_admin_id_users_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assist_sessions" ADD CONSTRAINT "assist_sessions_member_id_users_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assist_sessions_member_idx" ON "assist_sessions" USING btree ("member_id");--> statement-breakpoint
CREATE INDEX "assist_sessions_admin_idx" ON "assist_sessions" USING btree ("admin_id");