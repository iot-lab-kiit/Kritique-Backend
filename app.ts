import compress from "compression";
import cors from "cors";
import dotenv from "dotenv";
import express, { type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import methodOverride from "method-override";
import morgan from "morgan";
import path from "path";

dotenv.config();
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

import { authToken } from "./src/middleware/auth";
import bookmarkRoutes from "./src/routes/bookmark";
import facultyHTMLRoutes from "./src/routes/faculty.html";
import facultyJSONRoutes from "./src/routes/faculty.json";
import reviewHTMLRoutes from "./src/routes/review.html";
import reviewJSONRoutes from "./src/routes/review.json";
import userRoutes from "./src/routes/user";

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

app.use("/review", reviewHTMLRoutes);
app.use("/faculty", facultyHTMLRoutes);

app.use("/bookmark", apiLimiter, authToken, bookmarkRoutes);

app.use((_req: Request, res: Response) =>
  res.send({ message: "Teacher Review APi. Coded with ❤️ by IoT Web Team." }),
);

export default app;
