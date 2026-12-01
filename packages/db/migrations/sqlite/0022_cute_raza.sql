CREATE TABLE `lookalike_hits` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_type` text NOT NULL,
	`owner_id` text NOT NULL,
	`target` text NOT NULL,
	`candidate` text NOT NULL,
	`technique` text NOT NULL,
	`has_a` integer NOT NULL,
	`has_mx` integer NOT NULL,
	`active` integer NOT NULL,
	`first_seen` integer NOT NULL,
	`last_seen` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `lookalike_hits_uq` ON `lookalike_hits` (`owner_type`,`owner_id`,`candidate`);--> statement-breakpoint
ALTER TABLE `domains` ADD `lookalike_checked_at` integer;