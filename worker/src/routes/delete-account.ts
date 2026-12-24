import { Hono } from "hono";
import { html } from "hono/html";
import { DEVELOPER_NAME, SUPPORT_EMAIL } from "../constants/app";
import { renderPage } from "../lib/page";
import type { WorkerEnv } from "../middleware/error";

const routes = new Hono<WorkerEnv>();
const MAILTO = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("Delete my Kritique account")}`;

// Google Play links here from the store listing. Keep it in line with
// src/lib/delete-account.ts and the backup times in docs/production.md.
routes.get("/", (c) =>
  renderPage(c, {
    title: "Delete your Kritique account",
    description: "How to delete your account and what happens to your data.",
    body: html`<h1>Delete your Kritique account</h1>
<p>Kritique is made by ${DEVELOPER_NAME}. You can delete your account at any time, with or without the app.</p>
<h2>In the app</h2>
<ol>
<li>Open <strong>Profile</strong>.</li>
<li>Tap <strong>Delete Account</strong> and confirm.</li>
</ol>
<p>Your account is deleted right away.</p>
<h2>Without the app</h2>
<p>Send an email to <a href="${MAILTO}">${SUPPORT_EMAIL}</a> from the university address you sign in with, and ask us to delete your account. We delete it within 30 days and reply when it is done.</p>
<h2>What is deleted</h2>
<ul>
<li>Your name, email address, photo and sign-in</li>
<li>Your replies, votes, likes and dislikes</li>
<li>Your saved teachers, badges and notification settings</li>
<li>Your reports, blocked users, feedback and teacher suggestions</li>
</ul>
<h2>What is kept</h2>
<p><strong>Your reviews stay, without your name.</strong> They are shown as written by “Deleted student”, and nothing links them to you or to each other. To remove a review as well, delete it in the app <strong>before</strong> you delete your account, or ask for it in your email. We can’t find your reviews afterwards.</p>
<p>Backups can hold the deleted data for up to 30 more days. Then they are deleted too.</p>`,
  }),
);

export default routes;
