import express from "express";
import { getAllFaculty, getFacultyById } from "../controllers/faculty";
import {
  getFacultyReactions,
  reactToFaculty,
  removeReaction,
} from "../controllers/reaction";
import {
  facultyQuery,
  idParams,
  pagination,
  reactionBody,
  validate,
} from "../middleware/validate";

const router = express.Router();

router.get("/", validate({ query: facultyQuery }), getAllFaculty);
router.get(
  "/:id",
  validate({ params: idParams, query: pagination }),
  getFacultyById,
);
router.post(
  "/:id/reaction",
  validate({ params: idParams, body: reactionBody }),
  reactToFaculty,
);
router.delete("/:id/reaction", validate({ params: idParams }), removeReaction);
router.get(
  "/:id/reactions",
  validate({ params: idParams }),
  getFacultyReactions,
);

export default router;
