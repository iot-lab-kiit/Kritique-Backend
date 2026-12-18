import type { RequestHandler } from "express";
import { z } from "zod";
import { createResponse } from "../../response";
import { INVALID_REQUEST } from "../constants/statusCode";

const empty = z.strictObject({});
const queryBase = z.strictObject({
  _method: z.enum(["PUT", "DELETE", "put", "delete"]).optional(),
});

export function validate({
  body = empty,
  query = queryBase,
  params = empty,
}: {
  body?: z.ZodType;
  query?: z.ZodType;
  params?: z.ZodType;
} = {}): RequestHandler {
  return (req, res, next) => {
    const parsedBody = body.safeParse(req.body ?? {});
    const parsedQuery = query.safeParse(req.query);
    const parsedParams = params.safeParse(req.params);

    if (!parsedBody.success || !parsedQuery.success || !parsedParams.success) {
      res.status(400).send(createResponse(INVALID_REQUEST, null));
      return;
    }

    req.body = parsedBody.data;
    req.query = parsedQuery.data as typeof req.query;
    req.params = parsedParams.data as typeof req.params;
    next();
  };
}

export const objectId = z.string().regex(/^[a-f\d]{24}$/i);
export const uid = z.string().min(1).max(128);
export const idParams = z.strictObject({ id: objectId });
export const uidParams = z.strictObject({ id: uid });

function queryInteger(minimum: number, maximum: number) {
  return z
    .string()
    .regex(/^\d+$/)
    .transform(Number)
    .pipe(z.number().int().min(minimum).max(maximum));
}

export const pagination = queryBase.extend({
  page: queryInteger(0, 100_000).optional(),
  limit: queryInteger(1, 100).optional(),
});

export const facultyQuery = pagination.extend({
  name: z.string().trim().max(200).optional(),
  ids: z
    .string()
    .max(2_500)
    .refine((value) => {
      const ids = value.split(",").map((id) => id.trim());
      return (
        ids.length <= 100 && ids.every((id) => objectId.safeParse(id).success)
      );
    })
    .optional(),
});

// No author filter: listing every review by one user would link their anonymous reviews (#83).
export const allReviewsQuery = pagination;

export const facultyReviewsQuery = pagination.extend({
  sort: z.enum(["top", "newest", "latest"]).optional(),
});

const rating = z
  .union([
    z.number(),
    z
      .string()
      .regex(/^\d+(?:\.\d+)?$/)
      .transform(Number),
  ])
  .pipe(z.number().min(1).max(5));

const categoryRating = rating.nullable().optional();
const feedback = z.string().trim().min(1).max(10_000);

const reviewFields = z.strictObject({
  rating,
  feedback,
  teachingRating: categoryRating,
  behaviourRating: categoryRating,
  marksRating: categoryRating,
});

export const createReviewBody = reviewFields.extend({
  createdFor: objectId,
  // Older Android clients still send this field. The server derives identity from auth.
  createdBy: uid.nullable().optional(),
});

export const updateReviewBody = reviewFields
  .partial()
  .refine((values) => Object.values(values).some((value) => value != null));

export const loginBody = z.strictObject({
  token: z
    .string()
    .max(16_384)
    .regex(/^Bearer [^\s,]+$/)
    .optional(),
  role: z.enum(["user", "admin"]).optional(),
});

export const bookmarkBody = z.strictObject({ fic: objectId });
export const reactionBody = z.strictObject({
  type: z.enum(["like", "dislike"]),
});
export const voteBody = z.strictObject({ type: z.enum(["up", "down"]) });
