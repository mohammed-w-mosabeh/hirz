CREATE TABLE `provider_settings` (
	`provider` text PRIMARY KEY NOT NULL,
	`enabled` integer NOT NULL,
	`api_key_enc` blob,
	`rate_limit` text,
	`last_used_at` integer,
	`last_error` text,
	`updated_at` integer NOT NULL,
	`updated_by` text
);
