CREATE TABLE `faculty_summaries` (
	`faculty_id` text PRIMARY KEY NOT NULL,
	`university_id` text NOT NULL,
	`teaching` text,
	`marking` text,
	`strictness` text,
	`status` text NOT NULL,
	`model` text NOT NULL,
	`review_ids` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`university_id`) REFERENCES `universities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`university_id`,`faculty_id`) REFERENCES `faculty`(`university_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "faculty_summaries_status_check" CHECK("faculty_summaries"."status" in ('published','hidden'))
);
