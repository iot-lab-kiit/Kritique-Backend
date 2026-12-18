import { Hono } from "hono";
import { notFound, onError, type WorkerEnv } from "./middleware/error";
import { firebaseAuth } from "./middleware/firebase-auth";
import { requestId } from "./middleware/request-id";
import universities from "./routes/universities";

const app = new Hono<WorkerEnv>();
app.use("*", requestId);
app.onError(onError);
app.notFound(notFound);

// Public routes (`security: []` in openapi/v2.yaml) are registered first.
app.get("/healthz", (c) => c.json({ status: "ok" }));
app.route("/v2/universities", universities);

// Every other /v2 route requires a verified Firebase user. Register protected
// routers below this line so the middleware runs before them.
app.use("/v2/*", firebaseAuth);

export default app;
