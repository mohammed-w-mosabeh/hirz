CREATE TABLE `handle_checks` (
	`identity_id` text PRIMARY KEY NOT NULL,
	`checked_at` integer NOT NULL,
	`unknown` integer NOT NULL,
	FOREIGN KEY (`identity_id`) REFERENCES `identities`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `handle_hits` (
	`identity_id` text NOT NULL,
	`site` text NOT NULL,
	`status` text NOT NULL,
	`first_seen` integer NOT NULL,
	`last_seen` integer NOT NULL,
	PRIMARY KEY(`identity_id`, `site`),
	FOREIGN KEY (`identity_id`) REFERENCES `identities`(`id`) ON UPDATE no action ON DELETE cascade
);
