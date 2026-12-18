import compress from "compression";
import cors from "cors";
import dotenv from "dotenv";
import express, { type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import methodOverride from "method-override";
import morgan from "morgan";
import path from "path";
import { createResponse } from "./response";
import { INVALID_REQUEST } from "./src/constants/statusCode";
import {
  assertAuthConfiguration,
  authToken,
  requireAdmin,
} from "./src/middleware/auth";
import bookmarkRoutes from "./src/routes/bookmark";
import facultyHTMLRoutes from "./src/routes/faculty.html";
import facultyJSONRoutes from "./src/routes/faculty.json";
import reviewHTMLRoutes from "./src/routes/review.html";
import reviewJSONRoutes from "./src/routes/review.json";
import userRoutes from "./src/routes/user";

dotenv.config();
export function createApp() {
  assertAuthConfiguration();
  const app = express();
  const allowedOrigins = (process.env.CORS_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  const trustedProxies = (process.env.TRUSTED_PROXY_NETWORKS ?? "")
    .split(",")
    .map((network) => network.trim())
    .filter(Boolean);
  if (trustedProxies.length > 0) app.set("trust proxy", trustedProxies);

  const signInLimiter = rateLimit({
    windowMs: 60_000,
    limit: 30,
    standardHeaders: "draft-8",
    legacyHeaders: false,
  });
  const apiLimiter = rateLimit({
    windowMs: 60_000,
    limit: 300,
    standardHeaders: "draft-8",
    legacyHeaders: false,
  });

  app.use(helmet());
  app.use(compress());
  app.use(morgan("dev"));
  app.use(cors({ origin: allowedOrigins }));
  app.use("/authenticate", signInLimiter);
  app.use(express.json());
  app.set("view engine", "ejs");
  app.use(methodOverride("_method"));
  app.use(express.urlencoded({ extended: true }));
  app.set("views", path.join(__dirname, "/src/views"));

  app.use("/authenticate", userRoutes);
  app.use("/reviews", apiLimiter, authToken, reviewJSONRoutes);
  app.use("/faculties", apiLimiter, authToken, facultyJSONRoutes);

  app.use("/review", apiLimiter, requireAdmin, reviewHTMLRoutes);
  app.use("/faculty", apiLimiter, requireAdmin, facultyHTMLRoutes);

  app.use("/bookmark", apiLimiter, authToken, bookmarkRoutes);

  app.use((_req: Request, res: Response) =>
    res.send({ message: "Teacher Review APi. Coded with ❤️ by IoT Web Team." }),
  );

  const handleBodyError: express.ErrorRequestHandler = (
    error,
    _req,
    res,
    next,
  ) => {
    if (
      error?.type === "entity.parse.failed" ||
      error?.type === "entity.too.large"
    ) {
      res
        .status(error.type === "entity.too.large" ? 413 : 400)
        .send(createResponse(INVALID_REQUEST, null));
      return;
    }
    next(error);
  };
  app.use(handleBodyError);

  return app;
}

export default createApp();
