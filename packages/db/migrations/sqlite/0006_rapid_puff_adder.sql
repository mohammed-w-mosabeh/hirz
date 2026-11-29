CREATE TABLE `findings` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_type` text NOT NULL,
	`owner_id` text NOT NULL,
	`pillar` text NOT NULL,
	`kind` text NOT NULL,
	`severity` integer NOT NULL,
	`tier` text NOT NULL,
	`subject_type` text NOT NULL,
	`subject_id` text NOT NULL,
	`details_json` text NOT NULL,
	`status` text NOT NULL,
	`resolved_by` text,
	`facts_at` integer NOT NULL,
	`first_seen` integer NOT NULL,
	`last_seen` integer NOT NULL,
	`resolved_at` integer,
	`snoozed_until` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `findings_subject_uq` ON `findings` (`owner_type`,`owner_id`,`kind`,`subject_type`,`subject_id`);--> statement-breakpoint
CREATE INDEX `findings_owner_status_idx` ON `findings` (`owner_type`,`owner_id`,`status`);--> statement-breakpoint
CREATE TABLE `score_snapshots` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_type` text NOT NULL,
	`owner_id` text NOT NULL,
	`date` text NOT NULL,
	`total` integer,
	`coverage` integer NOT NULL,
	`pillars_json` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `score_snapshots_uq` ON `score_snapshots` (`owner_type`,`owner_id`,`date`);--> statement-breakpoint
CREATE TABLE `tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`finding_id` text NOT NULL,
	`kind` text NOT NULL,
	`effort_minutes` integer NOT NULL,
	`risk_reduction` integer NOT NULL,
	`week_start` text NOT NULL,
	`rolled_over` integer NOT NULL,
	`status` text NOT NULL,
	`completed_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`finding_id`) REFERENCES `findings`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `tasks_user_week_idx` ON `tasks` (`user_id`,`week_start`);