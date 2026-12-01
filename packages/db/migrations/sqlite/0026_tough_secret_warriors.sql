CREATE TABLE `app_reviews` (
	`user_id` text NOT NULL,
	`platform` text NOT NULL,
	`reviewed_at` integer NOT NULL,
	`removed` integer,
	`kept` integer,
	PRIMARY KEY(`user_id`, `platform`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
