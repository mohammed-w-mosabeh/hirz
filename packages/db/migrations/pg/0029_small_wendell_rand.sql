CREATE TABLE "program_enrollments" (
	"user_id" text NOT NULL,
	"program_key" text NOT NULL,
	"started_at" bigint NOT NULL,
	"completed_at" bigint,
	"manual_done" jsonb NOT NULL,
	CONSTRAINT "program_enrollments_user_id_program_key_pk" PRIMARY KEY("user_id","program_key")
);
--> statement-breakpoint
ALTER TABLE "program_enrollments" ADD CONSTRAINT "program_enrollments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;