CREATE TABLE `agents` (
	`id` text PRIMARY KEY NOT NULL,
	`network_id` text NOT NULL,
	`name` text NOT NULL,
	`enroll_hash` text,
	`enroll_expires_at` integer,
	`token_hash` text,
	`version` text,
	`platform` text,
	`last_seen_at` integer,
	`last_report_at` integer,
	`offline_notified_at` integer,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`network_id`) REFERENCES `networks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agents_enroll_hash_unique` ON `agents` (`enroll_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `agents_token_hash_unique` ON `agents` (`token_hash`);--> statement-breakpoint
CREATE INDEX `agents_network_idx` ON `agents` (`network_id`);--> statement-breakpoint
CREATE TABLE `net_devices` (
	`id` text PRIMARY KEY NOT NULL,
	`network_id` text NOT NULL,
	`key_bidx` text NOT NULL,
	`mac_enc` blob,
	`ip` text NOT NULL,
	`hostname_enc` blob,
	`vendor` text,
	`open_ports` text NOT NULL,
	`trusted` integer,
	`first_seen` integer NOT NULL,
	`last_seen` integer NOT NULL,
	FOREIGN KEY (`network_id`) REFERENCES `networks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `net_devices_key_uq` ON `net_devices` (`network_id`,`key_bidx`);--> statement-breakpoint
CREATE TABLE `networks` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_type` text NOT NULL,
	`owner_id` text NOT NULL,
	`name` text NOT NULL,
	`cidrs` text NOT NULL,
	`consent_at` integer,
	`consent_by` text,
	`baseline_at` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `networks_owner_idx` ON `networks` (`owner_type`,`owner_id`);