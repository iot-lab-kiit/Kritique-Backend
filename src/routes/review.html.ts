import express from "express";
import {
  renderFacultyReviews,
  renderGetAllReviews,
} from "../controllers/review";
import { idParams, validate } from "../middleware/validate";

const router = express.Router();

router.get("/", validate(), renderGetAllReviews);
router.get("/:id", validate({ params: idParams }), renderFacultyReviews);

export default router;
