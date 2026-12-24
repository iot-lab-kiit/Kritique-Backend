CREATE TABLE `faculty_suggestions` (
	`id` text PRIMARY KEY NOT NULL,
	`university_id` text NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`name_key` text NOT NULL,
	`department` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`faculty_id` text,
	`decided_by` text,
	`decided_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`university_id`) REFERENCES `universities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`university_id`,`user_id`) REFERENCES `users`(`university_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "faculty_suggestions_status_check" CHECK("faculty_suggestions"."status" in ('pending','approved','rejected'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `faculty_suggestions_pending_unique` ON `faculty_suggestions` (`university_id`,`name_key`) WHERE status = 'pending';--> statement-breakpoint
CREATE INDEX `faculty_suggestions_list_idx` ON `faculty_suggestions` (`university_id`,`status`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `faculty_suggestions_user_idx` ON `faculty_suggestions` (`user_id`,`created_at`);