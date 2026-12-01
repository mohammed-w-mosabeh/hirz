CREATE TABLE `program_enrollments` (
	`user_id` text NOT NULL,
	`program_key` text NOT NULL,
	`started_at` integer NOT NULL,
	`completed_at` integer,
	`manual_done` text NOT NULL,
	PRIMARY KEY(`user_id`, `program_key`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
