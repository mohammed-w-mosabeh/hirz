CREATE TABLE "recovery_drills" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"account_id" text NOT NULL,
	"due_at" bigint NOT NULL,
	"completed_at" bigint,
	"result" jsonb,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "recovery_drills" ADD CONSTRAINT "recovery_drills_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_drills" ADD CONSTRAINT "recovery_drills_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "recovery_drills_user_idx" ON "recovery_drills" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "recovery_drills_account_idx" ON "recovery_drills" USING btree ("account_id","completed_at");