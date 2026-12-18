CREATE TABLE `blocks` (
	`university_id` text NOT NULL,
	`user_id` text NOT NULL,
	`blocked_user_id` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`user_id`, `blocked_user_id`),
	FOREIGN KEY (`university_id`) REFERENCES `universities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`university_id`,`user_id`) REFERENCES `users`(`university_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`university_id`,`blocked_user_id`) REFERENCES `users`(`university_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "blocks_self_check" CHECK("blocks"."user_id" <> "blocks"."blocked_user_id")
);
--> statement-breakpoint
CREATE INDEX `blocks_blocked_user_idx` ON `blocks` (`blocked_user_id`);--> statement-breakpoint
CREATE TABLE `bookmarks` (
	`university_id` text NOT NULL,
	`user_id` text NOT NULL,
	`faculty_id` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`user_id`, `faculty_id`),
	FOREIGN KEY (`university_id`) REFERENCES `universities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`university_id`,`user_id`) REFERENCES `users`(`university_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`university_id`,`faculty_id`) REFERENCES `faculty`(`university_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `bookmarks_user_created_idx` ON `bookmarks` (`user_id`,`created_at`,`faculty_id`);--> statement-breakpoint
CREATE INDEX `bookmarks_faculty_idx` ON `bookmarks` (`faculty_id`);--> statement-breakpoint
CREATE TABLE `devices` (
	`token` text PRIMARY KEY NOT NULL,
	`university_id` text NOT NULL,
	`user_id` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`university_id`) REFERENCES `universities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`university_id`,`user_id`) REFERENCES `users`(`university_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `devices_user_idx` ON `devices` (`user_id`);--> statement-breakpoint
CREATE TABLE `faculty` (
	`id` text PRIMARY KEY NOT NULL,
	`university_id` text NOT NULL,
	`name` text NOT NULL,
	`department` text,
	`photo_url` text,
	`experience` real,
	`avg_rating` real DEFAULT 0 NOT NULL,
	`total_ratings` integer DEFAULT 0 NOT NULL,
	`teaching_sum` integer DEFAULT 0 NOT NULL,
	`teaching_count` integer DEFAULT 0 NOT NULL,
	`grading_sum` integer DEFAULT 0 NOT NULL,
	`grading_count` integer DEFAULT 0 NOT NULL,
	`attendance_sum` integer DEFAULT 0 NOT NULL,
	`attendance_count` integer DEFAULT 0 NOT NULL,
	`approachability_sum` integer DEFAULT 0 NOT NULL,
	`approachability_count` integer DEFAULT 0 NOT NULL,
	`bayesian_rating` real DEFAULT 0 NOT NULL,
	`likes` integer DEFAULT 0 NOT NULL,
	`dislikes` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`university_id`) REFERENCES `universities`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "faculty_rating_check" CHECK("faculty"."avg_rating" between 0 and 5 and "faculty"."bayesian_rating" between 0 and 5),
	CONSTRAINT "faculty_counts_check" CHECK("faculty"."total_ratings" >= 0
      and "faculty"."likes" >= 0
      and "faculty"."dislikes" >= 0
      and "faculty"."teaching_count" >= 0
      and "faculty"."teaching_sum" between "faculty"."teaching_count" and 5 * "faculty"."teaching_count"
      and "faculty"."grading_count" >= 0
      and "faculty"."grading_sum" between "faculty"."grading_count" and 5 * "faculty"."grading_count"
      and "faculty"."attendance_count" >= 0
      and "faculty"."attendance_sum" between "faculty"."attendance_count" and 5 * "faculty"."attendance_count"
      and "faculty"."approachability_count" >= 0
      and "faculty"."approachability_sum" between "faculty"."approachability_count" and 5 * "faculty"."approachability_count")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `faculty_tenant_id_unique` ON `faculty` (`university_id`,`id`);--> statement-breakpoint
CREATE INDEX `faculty_university_name_idx` ON `faculty` (`university_id`,`name`,`id`);--> statement-breakpoint
CREATE TABLE `faculty_reactions` (
	`university_id` text NOT NULL,
	`user_id` text NOT NULL,
	`faculty_id` text NOT NULL,
	`type` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`user_id`, `faculty_id`),
	FOREIGN KEY (`university_id`) REFERENCES `universities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`university_id`,`user_id`) REFERENCES `users`(`university_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`university_id`,`faculty_id`) REFERENCES `faculty`(`university_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "faculty_reactions_type_check" CHECK("faculty_reactions"."type" in ('like','dislike'))
);
--> statement-breakpoint
CREATE INDEX `faculty_reactions_faculty_idx` ON `faculty_reactions` (`faculty_id`);--> statement-breakpoint
CREATE TABLE `feedback` (
	`id` text PRIMARY KEY NOT NULL,
	`university_id` text NOT NULL,
	`user_id` text NOT NULL,
	`category` text NOT NULL,
	`message` text NOT NULL,
	`app_version` text NOT NULL,
	`device` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`university_id`) REFERENCES `universities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`university_id`,`user_id`) REFERENCES `users`(`university_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `feedback_user_idx` ON `feedback` (`user_id`);--> statement-breakpoint
CREATE INDEX `feedback_university_created_idx` ON `feedback` (`university_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `replies` (
	`id` text PRIMARY KEY NOT NULL,
	`university_id` text NOT NULL,
	`review_id` text NOT NULL,
	`user_id` text NOT NULL,
	`text` text NOT NULL,
	`masked_text` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`university_id`) REFERENCES `universities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`university_id`,`user_id`) REFERENCES `users`(`university_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`university_id`,`review_id`) REFERENCES `reviews`(`university_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "replies_status_check" CHECK("replies"."status" in ('pending','published','hidden','rejected'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `replies_tenant_id_unique` ON `replies` (`university_id`,`id`);--> statement-breakpoint
CREATE INDEX `replies_review_created_idx` ON `replies` (`review_id`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `replies_user_idx` ON `replies` (`user_id`);--> statement-breakpoint
CREATE TABLE `reports` (
	`id` text PRIMARY KEY NOT NULL,
	`university_id` text NOT NULL,
	`reporter_id` text NOT NULL,
	`target_type` text NOT NULL,
	`target_review_id` text,
	`target_reply_id` text,
	`target_user_id` text,
	`reason` text NOT NULL,
	`note` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`university_id`) REFERENCES `universities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`university_id`,`reporter_id`) REFERENCES `users`(`university_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`university_id`,`target_review_id`) REFERENCES `reviews`(`university_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`university_id`,`target_reply_id`) REFERENCES `replies`(`university_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`university_id`,`target_user_id`) REFERENCES `users`(`university_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "reports_target_check" CHECK(("reports"."target_type" = 'review'
      and "reports"."target_review_id" is not null
      and "reports"."target_reply_id" is null
      and "reports"."target_user_id" is null)
      or ("reports"."target_type" = 'reply'
      and "reports"."target_review_id" is null
      and "reports"."target_reply_id" is not null
      and "reports"."target_user_id" is null)
      or ("reports"."target_type" = 'user'
      and "reports"."target_review_id" is null
      and "reports"."target_reply_id" is null
      and "reports"."target_user_id" is not null)),
	CONSTRAINT "reports_reason_check" CHECK("reports"."reason" in ('harassment','personalInfo','falseInfo','spam','other'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `reports_reporter_review_unique` ON `reports` (`reporter_id`,`target_review_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `reports_reporter_reply_unique` ON `reports` (`reporter_id`,`target_reply_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `reports_reporter_user_unique` ON `reports` (`reporter_id`,`target_user_id`);--> statement-breakpoint
CREATE INDEX `reports_review_idx` ON `reports` (`target_review_id`);--> statement-breakpoint
CREATE INDEX `reports_reply_idx` ON `reports` (`target_reply_id`);--> statement-breakpoint
CREATE INDEX `reports_user_idx` ON `reports` (`target_user_id`);--> statement-breakpoint
CREATE TABLE `reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`university_id` text NOT NULL,
	`user_id` text NOT NULL,
	`faculty_id` text NOT NULL,
	`rating` real NOT NULL,
	`feedback` text,
	`masked_feedback` text,
	`teaching` integer,
	`grading` integer,
	`attendance` integer,
	`approachability` integer,
	`legacy_teaching_rating` real,
	`legacy_behaviour_rating` real,
	`legacy_marks_rating` real,
	`course` text,
	`semester` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`upvotes` integer DEFAULT 0 NOT NULL,
	`downvotes` integer DEFAULT 0 NOT NULL,
	`reply_count` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`university_id`) REFERENCES `universities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`university_id`,`user_id`) REFERENCES `users`(`university_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`university_id`,`faculty_id`) REFERENCES `faculty`(`university_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "reviews_rating_check" CHECK("reviews"."rating" between 1 and 5),
	CONSTRAINT "reviews_criteria_check" CHECK(("reviews"."teaching" is null
      or (typeof("reviews"."teaching") = 'integer'
      and "reviews"."teaching" between 1 and 5))
      and ("reviews"."grading" is null
      or (typeof("reviews"."grading") = 'integer'
      and "reviews"."grading" between 1 and 5))
      and ("reviews"."attendance" is null
      or (typeof("reviews"."attendance") = 'integer'
      and "reviews"."attendance" between 1 and 5))
      and ("reviews"."approachability" is null
      or (typeof("reviews"."approachability") = 'integer'
      and "reviews"."approachability" between 1 and 5))),
	CONSTRAINT "reviews_status_check" CHECK("reviews"."status" in ('pending','published','hidden','rejected')),
	CONSTRAINT "reviews_counts_check" CHECK("reviews"."upvotes" >= 0 and "reviews"."downvotes" >= 0 and "reviews"."reply_count" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `reviews_tenant_id_unique` ON `reviews` (`university_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `reviews_user_faculty_unique` ON `reviews` (`user_id`,`faculty_id`);--> statement-breakpoint
CREATE INDEX `reviews_faculty_created_idx` ON `reviews` (`faculty_id`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `reviews_user_created_idx` ON `reviews` (`user_id`,`created_at`,`id`);--> statement-breakpoint
CREATE TABLE `universities` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`short_name` text NOT NULL,
	`logo_url` text,
	`providers` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT "universities_status_check" CHECK("universities"."status" in ('active','inactive'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `universities_slug_unique` ON `universities` (`slug`);--> statement-breakpoint
CREATE TABLE `university_domains` (
	`domain` text PRIMARY KEY NOT NULL,
	`university_id` text NOT NULL,
	FOREIGN KEY (`university_id`) REFERENCES `universities`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "university_domains_lowercase_check" CHECK("university_domains"."domain" = lower("university_domains"."domain") and length("university_domains"."domain") > 0)
);
--> statement-breakpoint
CREATE INDEX `university_domains_university_idx` ON `university_domains` (`university_id`);--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`university_id` text NOT NULL,
	`firebase_uid` text NOT NULL,
	`name` text NOT NULL,
	`anon_name` text NOT NULL,
	`email` text,
	`photo_url` text,
	`role` text DEFAULT 'user' NOT NULL,
	`terms_version` text,
	`terms_accepted_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`university_id`) REFERENCES `universities`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "users_role_check" CHECK("users"."role" in ('user','admin'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_firebase_uid_unique` ON `users` (`firebase_uid`);--> statement-breakpoint
CREATE UNIQUE INDEX `users_tenant_id_unique` ON `users` (`university_id`,`id`);--> statement-breakpoint
CREATE TABLE `votes` (
	`university_id` text NOT NULL,
	`user_id` text NOT NULL,
	`review_id` text NOT NULL,
	`value` integer NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`user_id`, `review_id`),
	FOREIGN KEY (`university_id`) REFERENCES `universities`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`university_id`,`user_id`) REFERENCES `users`(`university_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`university_id`,`review_id`) REFERENCES `reviews`(`university_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "votes_value_check" CHECK("votes"."value" in (-1, 1))
);
--> statement-breakpoint
CREATE INDEX `votes_review_idx` ON `votes` (`review_id`);