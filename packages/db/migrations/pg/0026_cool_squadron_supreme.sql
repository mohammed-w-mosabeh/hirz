CREATE TABLE "app_reviews" (
	"user_id" text NOT NULL,
	"platform" text NOT NULL,
	"reviewed_at" bigint NOT NULL,
	"removed" integer,
	"kept" integer,
	CONSTRAINT "app_reviews_user_id_platform_pk" PRIMARY KEY("user_id","platform")
);
--> statement-breakpoint
ALTER TABLE "app_reviews" ADD CONSTRAINT "app_reviews_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;