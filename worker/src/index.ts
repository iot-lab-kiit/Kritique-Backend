import { Hono, type MiddlewareHandler } from "hono";
import { requireAdmin } from "./middleware/admin";
import { appCheck } from "./middleware/app-check";
import {
  apiError,
  notFound,
  onError,
  type WorkerEnv,
} from "./middleware/error";
import { firebaseAuth } from "./middleware/firebase-auth";
import { addressLimit, userLimit } from "./middleware/rate-limit";
import { requestId } from "./middleware/request-id";
import { tenant, termsGate } from "./middleware/tenant";
import blocks from "./routes/blocks";
import bookmarks from "./routes/bookmarks";
import deleteAccountPage from "./routes/delete-account";
import faculty from "./routes/faculty";
import facultySuggestions, {
  adminFacultySuggestions,
} from "./routes/faculty-suggestions";
import feedback from "./routes/feedback";
import me from "./routes/me";
import reactions from "./routes/reactions";
import replies from "./routes/replies";
import reports from "./routes/reports";
import reviews from "./routes/reviews";
import share from "./routes/share";
import universities from "./routes/universities";
import votes from "./routes/votes";
import wellKnown from "./routes/well-known";

// `auth` is swappable so tests can stand in for Google's signing keys.
export function createApp(auth: MiddlewareHandler = firebaseAuth) {
  const app = new Hono<WorkerEnv>();
  app.use("*", requestId);
  app.onError(onError);
  app.notFound(notFound);

  // Public routes (`security: []` in openapi/v2.yaml) are registered first.
  app.get("/healthz", (c) => c.json({ status: "ok" }));
  app.get("/readyz", async (c) => {
    try {
      await c.env.DB.execute("select 1");
      return c.json({ status: "ok" });
    } catch {
      return apiError(
        c,
        503,
        "SERVICE_UNAVAILABLE",
        "The database is unavailable.",
      );
    }
  });
  // For phones and browsers rather than the app, so not in openapi/v2.yaml.
  app.route("/.well-known", wellKnown);
  app.use("/f/*", addressLimit);
  app.route("/f", share);
  app.use("/delete-account", addressLimit);
  app.route("/delete-account", deleteAccountPage);

  app.use("/v2/*", addressLimit);
  app.route("/v2/universities", universities);

  // Every other /v2 route requires a verified Firebase user from a supported
  // university. Register protected routers below these lines.
  app.use("/v2/*", auth, appCheck, userLimit, tenant);
  app.use("/v2/reviews/*", termsGate);
  app.use("/v2/replies/*", termsGate);
  app.route("/v2/me", me);
  app.route("/v2/me/bookmarks", bookmarks);
  app.route("/v2/faculty", faculty);
  app.route("/v2/faculty", reactions);
  app.route("/v2/faculty-suggestions", facultySuggestions);
  app.route("/v2/reviews", reviews);
  app.route("/v2/reviews", votes);
  app.route("/v2", replies);
  app.route("/v2/reports", reports);
  app.route("/v2/blocks", blocks);
  app.route("/v2/feedback", feedback);

  app.use("/v2/admin/*", requireAdmin);
  app.route("/v2/admin/faculty-suggestions", adminFacultySuggestions);
  return app;
}

export default createApp();
