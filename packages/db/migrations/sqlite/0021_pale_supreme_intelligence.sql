CREATE TABLE `domains` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_type` text NOT NULL,
	`owner_id` text NOT NULL,
	`name` text NOT NULL,
	`dkim_selectors` text NOT NULL,
	`subdomains` text NOT NULL,
	`checks_json` text,
	`last_checked_at` integer,
	`expires_at` integer,
	`cert_expires_at` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `domains_owner_name_uq` ON `domains` (`owner_type`,`owner_id`,`name`);