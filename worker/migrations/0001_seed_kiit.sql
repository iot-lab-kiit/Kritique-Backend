INSERT INTO universities (id, slug, name, short_name, providers, status)
VALUES ('kiit', 'kiit', 'KIIT University', 'KIIT', '["google"]', 'active');
--> statement-breakpoint
INSERT INTO university_domains (domain, university_id)
VALUES ('kiit.ac.in', 'kiit');
