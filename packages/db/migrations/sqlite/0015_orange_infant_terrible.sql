CREATE TABLE `hibp_domain_results` (
	`domain` text PRIMARY KEY NOT NULL,
	`checked_at` integer,
	`error` text,
	`aliases` integer NOT NULL,
	`breach_pairs` integer NOT NULL,
	`stealer_pairs` integer NOT NULL,
	`data_enc` blob,
	`created_at` integer NOT NULL
);
