CREATE TABLE `oui_prefixes` (
	`prefix` text PRIMARY KEY NOT NULL,
	`bits` integer NOT NULL,
	`vendor` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `networks` ADD `router_enc` blob;