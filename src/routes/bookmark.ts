import express from "express";
import {
  addToBookmark,
  getBookmark,
  removeFromBookmark,
} from "../controllers/bookmark";
import { bookmarkBody, validate } from "../middleware/validate";

const router = express.Router();

router.get("/", validate(), getBookmark);
router.post("/", validate({ body: bookmarkBody }), addToBookmark);
router.delete("/", validate({ body: bookmarkBody }), removeFromBookmark);

export default router;
