CREATE TABLE "backups" (
	"id" text PRIMARY KEY NOT NULL,
	"started_at" bigint NOT NULL,
	"finished_at" bigint,
	"target" text NOT NULL,
	"size" integer,
	"status" text NOT NULL,
	"checksum" text,
	"error" text,
	"restore_tested_at" bigint,
	"restore_result" text
);
