CREATE TABLE `broker_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`broker_key` text,
	`broker_name` text NOT NULL,
	`website` text,
	`law` text NOT NULL,
	`status` text NOT NULL,
	`sent_at` integer NOT NULL,
	`follow_up_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `broker_requests_user_idx` ON `broker_requests` (`user_id`);--> statement-breakpoint
CREATE TABLE `brokers` (
	`key` text PRIMARY KEY NOT NULL,
	`source` text NOT NULL,
	`name` text NOT NULL,
	`dba` text,
	`website` text,
	`email` text,
	`rights_url` text,
	`country` text,
	`synced_at` integer NOT NULL
);
