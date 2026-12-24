import type { Context } from "hono";
import { html } from "hono/html";
import type { WorkerEnv } from "../middleware/error";

/** Escaped HTML, made with `html` from hono/html. */
type Html = ReturnType<typeof html>;

/** A small public web page. `html` escapes every value put into it. */
export function renderPage(
  c: Context<WorkerEnv>,
  options: {
    title: string;
    description: string;
    body: Html;
    status?: 200 | 404;
    /** In the middle of the screen, for a few short lines. */
    centered?: boolean;
  },
) {
  const { title, description, body, status = 200, centered = false } = options;
  // `no-transform` stops Cloudflare from hiding the support email behind a
  // script, which the policy below blocks.
  c.header("Cache-Control", "public, max-age=300, no-transform");
  // Pages have no scripts, images or forms, so nothing else may load.
  c.header(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  );
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "no-referrer");
  return c.html(
    html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} | Kritique</title>
<meta property="og:site_name" content="Kritique">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<style>
:root { color-scheme: light dark }
body { font: 18px/1.5 system-ui, sans-serif; margin: 0; padding: 24px; box-sizing: border-box }
main { max-width: 640px; margin: 0 auto; overflow-wrap: anywhere }
h1 { font-size: 28px; line-height: 1.2; margin: 0 0 8px }
h2 { font-size: 20px; margin: 32px 0 8px }
p { margin: 0 0 8px }
li { margin-bottom: 4px }
.centered { min-height: 100vh; display: grid; place-content: center; text-align: center }
.button { display: inline-block; margin-top: 24px; padding: 12px 24px; border-radius: 24px; background: #1a56db; color: #fff; text-decoration: none; font-weight: 600 }
</style>
</head>
<body${centered ? html` class="centered"` : ""}>
<main>
${body}
</main>
</body>
</html>`,
    status,
  );
}
