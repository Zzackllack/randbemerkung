CREATE TABLE `installations` (
	`id` integer PRIMARY KEY NOT NULL,
	`account_login` text NOT NULL,
	`account_type` text DEFAULT 'User' NOT NULL,
	`allowed` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `repositories` (
	`id` integer PRIMARY KEY NOT NULL,
	`installation_id` integer NOT NULL,
	`full_name` text NOT NULL,
	`private` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`installation_id`) REFERENCES `installations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `repositories_installation_idx` ON `repositories` (`installation_id`);--> statement-breakpoint
CREATE TABLE `review_findings` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`run_id` text NOT NULL,
	`path` text NOT NULL,
	`line` integer NOT NULL,
	`start_line` integer,
	`side` text NOT NULL,
	`severity` text NOT NULL,
	`title` text,
	`body` text NOT NULL,
	`anchored` integer NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `review_runs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `review_findings_run_idx` ON `review_findings` (`run_id`);--> statement-breakpoint
CREATE TABLE `review_runs` (
	`sequence` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`id` text NOT NULL,
	`installation_id` integer NOT NULL,
	`repo_full_name` text NOT NULL,
	`pr_number` integer NOT NULL,
	`pr_title` text NOT NULL,
	`pr_author` text NOT NULL,
	`head_sha` text NOT NULL,
	`base_sha` text NOT NULL,
	`trigger` text NOT NULL,
	`status` text NOT NULL,
	`verdict` text,
	`summary` text,
	`model` text NOT NULL,
	`check_run_id` integer,
	`check_conclusion` text,
	`review_id` integer,
	`review_url` text,
	`error` text,
	`created_at` text NOT NULL,
	`started_at` text,
	`finished_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `review_runs_id_unique` ON `review_runs` (`id`);--> statement-breakpoint
CREATE INDEX `review_runs_status_idx` ON `review_runs` (`status`);--> statement-breakpoint
CREATE INDEX `review_runs_head_idx` ON `review_runs` (`repo_full_name`,`pr_number`,`head_sha`);--> statement-breakpoint
CREATE INDEX `review_runs_created_idx` ON `review_runs` (`created_at`);--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` text NOT NULL
);
