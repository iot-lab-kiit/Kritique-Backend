-- Fills in the four rating averages (#139) of faculty already in the database.
-- Same expressions as src/db/faculty-stats.ts when this was written.
UPDATE faculty SET
  teaching_sum = (select coalesce(sum(coalesce(r.teaching, r.legacy_teaching_rating, r.rating)), 0) from reviews r
  where r.university_id = faculty.university_id
    and r.faculty_id = faculty.id and r.status = 'published'),
  teaching_count = (select count(*) from reviews r
  where r.university_id = faculty.university_id
    and r.faculty_id = faculty.id and r.status = 'published'),
  grading_sum = (select coalesce(sum(coalesce(r.grading, r.legacy_marks_rating, r.rating)), 0) from reviews r
  where r.university_id = faculty.university_id
    and r.faculty_id = faculty.id and r.status = 'published'),
  grading_count = (select count(*) from reviews r
  where r.university_id = faculty.university_id
    and r.faculty_id = faculty.id and r.status = 'published'),
  attendance_sum = (select coalesce(sum(coalesce(r.attendance, r.rating)), 0) from reviews r
  where r.university_id = faculty.university_id
    and r.faculty_id = faculty.id and r.status = 'published'),
  attendance_count = (select count(*) from reviews r
  where r.university_id = faculty.university_id
    and r.faculty_id = faculty.id and r.status = 'published'),
  approachability_sum = (select coalesce(sum(coalesce(r.approachability, r.legacy_behaviour_rating, r.rating)), 0) from reviews r
  where r.university_id = faculty.university_id
    and r.faculty_id = faculty.id and r.status = 'published'),
  approachability_count = (select count(*) from reviews r
  where r.university_id = faculty.university_id
    and r.faculty_id = faculty.id and r.status = 'published');
