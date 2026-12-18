import express from "express";
import {
  renderGetAllFaculties,
  renderGetFacultyById,
} from "../controllers/faculty";
import { idParams, validate } from "../middleware/validate";

const router = express.Router();

router.get("/", validate(), renderGetAllFaculties);
router.get("/:id", validate({ params: idParams }), renderGetFacultyById);

export default router;
