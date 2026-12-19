// Faculty aggregates as SQL over the faculty member's published reviews, in
// `UPDATE faculty SET <column> = <expression>` form. The API (per write) and
// the Mongo migration (all rows) share them so both compute the same numbers.
// The Bayesian score shrinks small samples toward the university's mean
// rating with the weight of PRIOR_WEIGHT reviews.
export const PRIOR_WEIGHT = 5;

const published = (expression: string) => `(select ${expression} from reviews r
  where r.university_id = faculty.university_id
    and r.faculty_id = faculty.id and r.status = 'published')`;

const criteria = ["teaching", "grading", "attendance", "approachability"];

export const FACULTY_STATS: Record<string, string> = {
  total_ratings: published("count(*)"),
  avg_rating: published("coalesce(round(avg(r.rating), 2), 0)"),
  bayesian_rating: published(`case when count(*) = 0 then 0 else round(
    (${PRIOR_WEIGHT} * coalesce((select avg(f.avg_rating) from faculty f
      where f.university_id = faculty.university_id
        and f.total_ratings > 0 and f.id <> faculty.id), avg(r.rating))
    + sum(r.rating)) / (${PRIOR_WEIGHT} + count(*)), 4) end`),
  ...Object.fromEntries(
    criteria.flatMap((name) => [
      [`${name}_sum`, published(`coalesce(sum(r.${name}), 0)`)],
      [`${name}_count`, published(`count(r.${name})`)],
    ]),
  ),
};
