ALTER TABLE `endpoints` ADD `enroll_hash` text;--> statement-breakpoint
ALTER TABLE `endpoints` ADD `enroll_expires_at` integer;--> statement-breakpoint
ALTER TABLE `endpoints` ADD `token_hash` text;--> statement-breakpoint
ALTER TABLE `endpoints` ADD `agent_version` text;--> statement-breakpoint
ALTER TABLE `endpoints` ADD `agent_checks` text;--> statement-breakpoint
ALTER TABLE `endpoints` ADD `pending_updates` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `endpoints_enroll_hash_unique` ON `endpoints` (`enroll_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `endpoints_token_hash_unique` ON `endpoints` (`token_hash`);