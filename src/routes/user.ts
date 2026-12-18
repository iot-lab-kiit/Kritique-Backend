import express from "express";
import { authorizeUser, deleteUser } from "../controllers/user";
import { requireAccountAuth } from "../middleware/auth";
import { loginBody, uidParams, validate } from "../middleware/validate";

const router = express.Router();

router.post("/", validate({ body: loginBody }), authorizeUser);
router.delete(
  "/:id",
  requireAccountAuth,
  validate({ params: uidParams }),
  deleteUser,
);

export default router;
