CREATE TABLE `breaches` (
	`id` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`provider_key` text NOT NULL,
	`name` text NOT NULL,
	`title` text NOT NULL,
	`domain` text,
	`breach_date` text,
	`added_date` integer,
	`modified_date` integer,
	`pwn_count` integer,
	`data_classes` text NOT NULL,
	`flags` text NOT NULL,
	`description` text,
	`synced_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `breaches_provider_key_uq` ON `breaches` (`provider`,`provider_key`);--> statement-breakpoint
CREATE INDEX `breaches_name_idx` ON `breaches` (`name`);--> statement-breakpoint
CREATE INDEX `breaches_domain_idx` ON `breaches` (`domain`);--> statement-breakpoint
CREATE TABLE `identities` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`type` text NOT NULL,
	`value_enc` blob NOT NULL,
	`value_bidx` text NOT NULL,
	`label` text,
	`storage` text NOT NULL,
	`monitor` integer NOT NULL,
	`last_checked_at` integer,
	`last_check_provider` text,
	`last_check_error` text,
	`verified_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `identities_user_bidx_uq` ON `identities` (`user_id`,`value_bidx`);--> statement-breakpoint
CREATE TABLE `identity_breaches` (
	`id` text PRIMARY KEY NOT NULL,
	`identity_id` text NOT NULL,
	`breach_id` text NOT NULL,
	`provider` text NOT NULL,
	`first_seen` integer NOT NULL,
	`status` text NOT NULL,
	`resolved_at` integer,
	`history` text NOT NULL,
	FOREIGN KEY (`identity_id`) REFERENCES `identities`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`breach_id`) REFERENCES `breaches`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `identity_breaches_uq` ON `identity_breaches` (`identity_id`,`breach_id`);--> statement-breakpoint
CREATE TABLE `jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`dedupe_key` text,
	`payload` text NOT NULL,
	`status` text NOT NULL,
	`run_at` integer NOT NULL,
	`attempts` integer NOT NULL,
	`max_attempts` integer NOT NULL,
	`last_error` text,
	`locked_at` integer,
	`locked_by` text,
	`created_at` integer NOT NULL,
	`finished_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `jobs_dedupe_key_unique` ON `jobs` (`dedupe_key`);--> statement-breakpoint
CREATE INDEX `jobs_due_idx` ON `jobs` (`status`,`run_at`);