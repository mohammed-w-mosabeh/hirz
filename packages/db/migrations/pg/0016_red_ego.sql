CREATE TABLE "agents" (
	"id" text PRIMARY KEY NOT NULL,
	"network_id" text NOT NULL,
	"name" text NOT NULL,
	"enroll_hash" text,
	"enroll_expires_at" bigint,
	"token_hash" text,
	"version" text,
	"platform" text,
	"last_seen_at" bigint,
	"last_report_at" bigint,
	"offline_notified_at" bigint,
	"created_by" text NOT NULL,
	"created_at" bigint NOT NULL,
	CONSTRAINT "agents_enroll_hash_unique" UNIQUE("enroll_hash"),
	CONSTRAINT "agents_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "net_devices" (
	"id" text PRIMARY KEY NOT NULL,
	"network_id" text NOT NULL,
	"key_bidx" text NOT NULL,
	"mac_enc" "bytea",
	"ip" text NOT NULL,
	"hostname_enc" "bytea",
	"vendor" text,
	"open_ports" jsonb NOT NULL,
	"trusted" boolean,
	"first_seen" bigint NOT NULL,
	"last_seen" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "networks" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_type" text NOT NULL,
	"owner_id" text NOT NULL,
	"name" text NOT NULL,
	"cidrs" jsonb NOT NULL,
	"consent_at" bigint,
	"consent_by" text,
	"baseline_at" bigint,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_network_id_networks_id_fk" FOREIGN KEY ("network_id") REFERENCES "public"."networks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "net_devices" ADD CONSTRAINT "net_devices_network_id_networks_id_fk" FOREIGN KEY ("network_id") REFERENCES "public"."networks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agents_network_idx" ON "agents" USING btree ("network_id");--> statement-breakpoint
CREATE UNIQUE INDEX "net_devices_key_uq" ON "net_devices" USING btree ("network_id","key_bidx");--> statement-breakpoint
CREATE INDEX "networks_owner_idx" ON "networks" USING btree ("owner_type","owner_id");