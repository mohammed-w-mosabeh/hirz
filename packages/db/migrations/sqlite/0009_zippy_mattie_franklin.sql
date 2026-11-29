CREATE TABLE `backups` (
	`id` text PRIMARY KEY NOT NULL,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`target` text NOT NULL,
	`size` integer,
	`status` text NOT NULL,
	`checksum` text,
	`error` text,
	`restore_tested_at` integer,
	`restore_result` text
);
