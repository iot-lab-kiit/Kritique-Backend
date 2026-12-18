import express from "express";
import { z } from "zod";
import {
  createReview,
  deleteReview,
  getAllReview,
  getFacultyReviewById,
  getUserHistory,
  updateReview,
} from "../controllers/review";
import { getReviewVotes, removeVote, voteReview } from "../controllers/vote";
import {
  allReviewsQuery,
  createReviewBody,
  facultyReviewsQuery,
  idParams,
  objectId,
  pagination,
  uidParams,
  updateReviewBody,
  validate,
  voteBody,
} from "../middleware/validate";

const router = express.Router();

router.get("/", validate({ query: allReviewsQuery }), getAllReview);
router.post("/", validate({ body: createReviewBody }), createReview);
router.get(
  "/:facultyId",
  validate({
    params: z.strictObject({ facultyId: objectId }),
    query: facultyReviewsQuery,
  }),
  getFacultyReviewById,
);
router.put(
  "/:reviewId",
  validate({
    params: z.strictObject({ reviewId: objectId }),
    body: updateReviewBody,
  }),
  updateReview,
);
router.delete("/:id", validate({ params: idParams }), deleteReview);
router.get(
  "/:id/history",
  validate({ params: uidParams, query: pagination }),
  getUserHistory,
);
router.post(
  "/:id/vote",
  validate({ params: idParams, body: voteBody }),
  voteReview,
);
router.delete("/:id/vote", validate({ params: idParams }), removeVote);
router.get("/:id/votes", validate({ params: idParams }), getReviewVotes);

export default router;
