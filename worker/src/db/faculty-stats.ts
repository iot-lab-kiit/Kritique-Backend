// Faculty aggregates as SQL over the faculty member's published reviews, in
// `UPDATE faculty SET <column> = <expression>` form. The API (per write) and
// the Mongo migration (all rows) share them so both compute the same numbers.
// The Bayesian score shrinks small samples toward the university's mean
// rating with the weight of PRIOR_WEIGHT reviews.
export const PRIOR_WEIGHT = 5;

const published = (expression: string) => `(select ${expression} from reviews r
  where r.university_id = faculty.university_id
    and r.faculty_id = faculty.id and r.status = 'published')`;

// Reviews from before the four separate ratings (#139) count with the separate
// rating v1 saved, or else with their overall rating.
const criteria = {
  teaching: "r.teaching, r.legacy_teaching_rating, r.rating",
  grading: "r.grading, r.legacy_marks_rating, r.rating",
  attendance: "r.attendance, r.rating",
  approachability: "r.approachability, r.legacy_behaviour_rating, r.rating",
};

export const FACULTY_STATS: Record<string, string> = {
  total_ratings: published("count(*)"),
  avg_rating: published("coalesce(round(avg(r.rating), 2), 0)"),
  bayesian_rating: published(`case when count(*) = 0 then 0 else round(
    (${PRIOR_WEIGHT} * coalesce((select avg(f.avg_rating) from faculty f
      where f.university_id = faculty.university_id
        and f.total_ratings > 0 and f.id <> faculty.id), avg(r.rating))
    + sum(r.rating)) / (${PRIOR_WEIGHT} + count(*)), 4) end`),
  ...Object.fromEntries(
    Object.entries(criteria).flatMap(([name, values]) => [
      [`${name}_sum`, published(`coalesce(sum(coalesce(${values})), 0)`)],
      [`${name}_count`, published("count(*)")],
    ]),
  ),
};
