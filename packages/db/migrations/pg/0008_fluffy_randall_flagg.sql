CREATE TABLE "notification_channels" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_type" text NOT NULL,
	"owner_id" text NOT NULL,
	"type" text NOT NULL,
	"name" text NOT NULL,
	"config_enc" "bytea" NOT NULL,
	"min_severity" text NOT NULL,
	"detail" text NOT NULL,
	"quiet_hours" jsonb,
	"enabled" boolean NOT NULL,
	"last_sent_at" bigint,
	"last_error" text,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notifications_log" (
	"id" text PRIMARY KEY NOT NULL,
	"channel_id" text NOT NULL,
	"event" text NOT NULL,
	"severity" text NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "notifications_log" ADD CONSTRAINT "notifications_log_channel_id_notification_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."notification_channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notification_channels_owner_idx" ON "notification_channels" USING btree ("owner_type","owner_id");--> statement-breakpoint
CREATE INDEX "notifications_log_channel_idx" ON "notifications_log" USING btree ("channel_id","created_at");