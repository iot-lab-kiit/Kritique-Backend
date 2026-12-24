CREATE TABLE `moderation_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`university_id` text NOT NULL,
	`review_id` text,
	`reply_id` text,
	`status` text DEFAULT 'queued' NOT NULL,
	`category` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`run_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`university_id`) REFERENCES `universities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`university_id`,`review_id`) REFERENCES `reviews`(`university_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`university_id`,`reply_id`) REFERENCES `replies`(`university_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "moderation_jobs_target_check" CHECK(("moderation_jobs"."review_id" is null) <> ("moderation_jobs"."reply_id" is null)),
	CONSTRAINT "moderation_jobs_status_check" CHECK("moderation_jobs"."status" in ('queued','allowed','flagged'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `moderation_jobs_review_unique` ON `moderation_jobs` (`review_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `moderation_jobs_reply_unique` ON `moderation_jobs` (`reply_id`);--> statement-breakpoint
CREATE INDEX `moderation_jobs_due_idx` ON `moderation_jobs` (`status`,`run_at`);