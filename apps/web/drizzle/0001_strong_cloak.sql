CREATE TABLE `branding` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`badge_color` text NOT NULL,
	`avatar` text,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `branding_changes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`actor_id` text NOT NULL,
	`actor_email` text NOT NULL,
	`changes` text NOT NULL
);
