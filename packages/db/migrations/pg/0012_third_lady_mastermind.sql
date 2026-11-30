CREATE TABLE "key_enrollments" (
	"key_id" text NOT NULL,
	"account_id" text NOT NULL,
	"user_id" text NOT NULL,
	CONSTRAINT "key_enrollments_key_id_account_id_pk" PRIMARY KEY("key_id","account_id")
);
--> statement-breakpoint
CREATE TABLE "security_keys" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"model" text,
	"location_enc" "bytea",
	"added_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "key_enrollments" ADD CONSTRAINT "key_enrollments_key_id_security_keys_id_fk" FOREIGN KEY ("key_id") REFERENCES "public"."security_keys"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "key_enrollments" ADD CONSTRAINT "key_enrollments_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "key_enrollments" ADD CONSTRAINT "key_enrollments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "security_keys" ADD CONSTRAINT "security_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "key_enrollments_account_idx" ON "key_enrollments" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "key_enrollments_user_idx" ON "key_enrollments" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "security_keys_user_idx" ON "security_keys" USING btree ("user_id");