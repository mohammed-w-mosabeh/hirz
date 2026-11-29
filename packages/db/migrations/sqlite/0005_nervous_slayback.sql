CREATE TABLE `accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`household_id` text,
	`domain` text NOT NULL,
	`label` text NOT NULL,
	`identity_id` text,
	`username_bidx` text,
	`tier` text NOT NULL,
	`tier_source` text NOT NULL,
	`twofa_methods` text NOT NULL,
	`twofa_phone_id` text,
	`sms_fallback` integer NOT NULL,
	`recovery` text NOT NULL,
	`status` text NOT NULL,
	`last_reviewed_at` integer,
	`notes_enc` blob,
	`source` text NOT NULL,
	`edited` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`identity_id`) REFERENCES `identities`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`twofa_phone_id`) REFERENCES `identities`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `accounts_user_idx` ON `accounts` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `accounts_user_domain_bidx_uq` ON `accounts` (`user_id`,`domain`,`username_bidx`);--> statement-breakpoint
CREATE TABLE `site_datasets` (
	`id` text PRIMARY KEY NOT NULL,
	`dataset` text NOT NULL,
	`domain` text NOT NULL,
	`data` text NOT NULL,
	`synced_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `site_datasets_uq` ON `site_datasets` (`dataset`,`domain`);