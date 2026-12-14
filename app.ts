import compress from "compression";
import cors from "cors";
import dotenv from "dotenv";
import express, { type Request, type Response } from "express";
import methodOverride from "method-override";
import morgan from "morgan";
import path from "path";

dotenv.config();
const app = express();
const corsOptions = { origin: "*", optionssuccessStatus: 200 };

import { authToken } from "./src/middleware/auth";
import bookmarkRoutes from "./src/routes/bookmark";
import facultyHTMLRoutes from "./src/routes/faculty.html";
import facultyJSONRoutes from "./src/routes/faculty.json";
import reviewHTMLRoutes from "./src/routes/review.html";
import reviewJSONRoutes from "./src/routes/review.json";
import userRoutes from "./src/routes/user";

app.use(compress());
app.use(morgan("dev"));
app.use(express.json());
app.use(cors(corsOptions));
app.set("view engine", "ejs");
app.use(methodOverride("_method"));
app.use(express.urlencoded({ extended: true }));
app.set("views", path.join(__dirname, "/src/views"));

app.use("/authenticate", userRoutes);
app.use("/reviews", authToken, reviewJSONRoutes);
app.use("/faculties", authToken, facultyJSONRoutes);

app.use("/review", reviewHTMLRoutes);
app.use("/faculty", facultyHTMLRoutes);

app.use("/bookmark", authToken, bookmarkRoutes);

app.use((_req: Request, res: Response) =>
  res.send({ message: "Teacher Review APi. Coded with ❤️ by IoT Web Team." }),
);

export default app;
