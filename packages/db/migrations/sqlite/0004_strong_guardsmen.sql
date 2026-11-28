CREATE TABLE `client_secret_wraps` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`credential_id` text,
	`salt` text,
	`wrapped` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `cs_wraps_user_cred_uq` ON `client_secret_wraps` (`user_id`,`credential_id`);--> statement-breakpoint
CREATE TABLE `vault_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`import_id` text NOT NULL,
	`user_id` text NOT NULL,
	`account_id` text,
	`domain` text,
	`username_bidx` text,
	`strength` integer,
	`crack_bucket` text,
	`length_bucket` text,
	`pwned_count` integer,
	`reuse_group` text,
	`household_reuse_tag` text,
	`url_insecure` integer NOT NULL,
	`has_totp` integer NOT NULL,
	`has_passkey` integer NOT NULL,
	`pw_modified_at` integer,
	FOREIGN KEY (`import_id`) REFERENCES `vault_imports`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `vault_entries_import_idx` ON `vault_entries` (`import_id`);--> statement-breakpoint
CREATE INDEX `vault_entries_user_reuse_idx` ON `vault_entries` (`user_id`,`reuse_group`);--> statement-breakpoint
CREATE TABLE `vault_imports` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`source_type` text NOT NULL,
	`via` text NOT NULL,
	`imported_at` integer NOT NULL,
	`entry_count` integer NOT NULL,
	`summary_json` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `vault_imports_user_idx` ON `vault_imports` (`user_id`,`imported_at`);