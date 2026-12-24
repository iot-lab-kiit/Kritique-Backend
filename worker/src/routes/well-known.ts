import { Hono } from "hono";
import { ANDROID_PACKAGE } from "../constants/app";
import { notFound, type WorkerEnv } from "../middleware/error";

/**
 * SHA-256 of the certificate Google Play signs the app with (Play Console, App
 * integrity). Public: anyone can read it from the installed app.
 */
const PLAY_CERT =
  "AB:D5:67:97:E7:8C:8C:96:9E:7E:DA:1C:FB:D4:70:38:4C:B9:C2:39:DA:4C:F3:51:52:89:B6:BF:6F:DE:2D:0D";

const routes = new Hono<WorkerEnv>();

// Phones read these files to check that our app may open this domain's links.
// They must be served directly, without a redirect.

routes.get("/assetlinks.json", (c) => {
  c.header("Cache-Control", "public, max-age=3600");
  return c.json([
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: {
        namespace: "android_app",
        package_name: ANDROID_PACKAGE,
        sha256_cert_fingerprints: [
          PLAY_CERT,
          ...(c.env.ANDROID_TEST_CERTS ?? []),
        ],
      },
    },
  ]);
});

routes.get("/apple-app-site-association", (c) => {
  if (!c.env.APPLE_APP_ID) return notFound(c);
  c.header("Cache-Control", "public, max-age=3600");
  return c.json({
    applinks: {
      details: [
        { appIDs: [c.env.APPLE_APP_ID], components: [{ "/": "/f/*" }] },
      ],
    },
  });
});

export default routes;
