import { Hono } from "hono";
import { onError, type WorkerEnv } from "./middleware/error";
import { requestId } from "./middleware/request-id";
import universities from "./routes/universities";

const app = new Hono<WorkerEnv>();
app.use("*", requestId);
app.onError(onError);

app.get("/healthz", (c) => c.json({ status: "ok" }));
app.route("/v2/universities", universities);

export default app;
