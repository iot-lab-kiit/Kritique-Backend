# v2 API endpoints

Every endpoint of the v2 API in [`worker/`](../worker/README.md). The exact request and response shapes, with examples, are in [`openapi/v2.yaml`](../openapi/v2.yaml). If the two differ, the spec is right. The old API is in [v1.md](v1.md).

[Basics](#basics) · [Health](#health) · [Universities](#universities) · [Account](#account) · [Faculty](#faculty) · [Reviews](#reviews) · [Replies](#replies) · [Bookmarks](#bookmarks) · [Notifications](#notifications) · [Safety](#safety) · [Feedback](#feedback) · [Admin](#admin) · [Shared links](#shared-links) · [Errors](#errors)

## Basics

**Servers.** Paths below go after one of these:

| Server | Address | Data |
|---|---|---|
| Staging | `https://kritique-staging-api.iotkiit.in` | Shared by the team, real sign-in |
| Local | `http://127.0.0.1:8787` | [Your own copy](../worker/README.md#local-development) |
| Mock | `http://127.0.0.1:4010` | [Fixed examples](../README.md#openapi-v2-and-prism-mock), any token works |

There is no production server for v2 yet. The released app still uses [v1](v1.md).

**Sign-in.** Every endpoint except health and universities needs `Authorization: Bearer <Firebase ID token>`. The server works out the university from the verified email, and a caller only ever sees that university's data.

**First call.** After sign-in, call `PUT /v2/me` to create the account. Until then, most writes answer `404 NOT_FOUND`.

**Terms.** When the server has a `TERMS_VERSION`, creating or editing reviews and replies, and voting, answer `403 TERMS_REQUIRED` until the caller accepts it with `POST /v2/me/terms`.

**Lists.** Lists marked "paged" take `limit` (1 to 50, default 20) and `cursor`, and return `{ "items": [...], "nextCursor": "..." }`. Send `nextCursor` back as `cursor` for the next page. It is `null` on the last page.

**Input.** Bodies are JSON. Unknown fields are rejected. Text is trimmed and can't be empty.

**Limits.** Each signed-in user can make 120 reads (`GET`) and 30 writes a minute. Over that, the server answers `429 RATE_LIMITED`, with the seconds to wait in `Retry-After`. There is also a much higher limit per internet address, because a whole campus can share one.

**App Check.** When it is on, every endpoint that needs sign-in also needs `X-Firebase-AppCheck: <App Check token>`. It is off everywhere for now.

**Repeating a call.** `PUT` and `DELETE` on votes, reactions, bookmarks and blocks are safe to repeat.

**Optional headers.** Apps should send `X-App-Version` and `X-Platform` (`android` or `ios`). `X-Request-Id` (a UUID) comes back in the response and helps find a request in the logs.

## Health

No sign-in.

| Endpoint | What it does |
|---|---|
| `GET /healthz` | Is the server running? |
| `GET /readyz` | Can the server reach its database? `503` if not. |

## Universities

No sign-in.

| Endpoint | What it does |
|---|---|
| `GET /v2/universities` | Active universities, for the picker before sign-in. Paged. |

## Account

| Endpoint | What it does |
|---|---|
| `GET /v2/me` | The caller's account. `404` until it is created. |
| `PUT /v2/me` | Creates the account (`201`), or returns the existing one (`200`). No body. |
| `DELETE /v2/me` | Deletes the account. Its reviews stay, shown as "Deleted student". Everything else is deleted. On production this includes the Firebase sign-in, so sign out afterwards. |
| `POST /v2/me/terms` | Accepts the terms. Body: `termsVersion`. |
| `GET /v2/me/reviews` | The caller's own reviews in every status, including hidden ones. Paged. |

## Faculty

| Endpoint | What it does |
|---|---|
| `GET /v2/faculty` | All faculty of the university, by name. Paged. |
| `GET /v2/faculty/search` | Search by name or department. All optional: `q` (up to 100 characters; without it, everyone is listed), `department`, `sort` (`rating` by default, `reviews` or `trending`). Paged. |
| `GET /v2/faculty/{facultyId}` | One teacher: profile, average ratings and, when turned on, [`aiSummary`](ai-summaries.md). |
| `GET /v2/faculty/{facultyId}/reactions` | Like and dislike counts, and the caller's own reaction. |
| `PUT /v2/faculty/{facultyId}/reactions` | Likes or dislikes a teacher. Body: `type` (`like` or `dislike`). |
| `DELETE /v2/faculty/{facultyId}/reactions` | Removes the caller's reaction. |
| `POST /v2/faculty-suggestions` | Asks the admins to add a missing teacher. Body: `name`, optional `department`. Up to 5 per caller in 24 hours. `409` if the teacher is already listed or the caller already suggested them. |

`sort=trending` puts teachers with the most recent activity first, good or bad. A review counts half as much after 7 days, a quarter after 14, and so on. A vote counts for a fifth of a review, and each voter once per teacher. It is updated every 15 minutes.

Search first looks for the words exactly as typed. If nobody matches, it allows small spelling mistakes ("vikash hasija" finds Vikas Hassija).

## Reviews

| Endpoint | What it does |
|---|---|
| `GET /v2/faculty/{facultyId}/reviews` | Reviews of one teacher. `sort`: `newest` (default) or `helpful`. Paged. |
| `GET /v2/reviews` | Reviews from the whole university. Same `sort`. Paged. |
| `POST /v2/reviews` | Writes a review. One per teacher: a second answers `409 ALREADY_REVIEWED`. |
| `PATCH /v2/reviews/{reviewId}` | Edits the caller's own review. Send only the fields to change. |
| `DELETE /v2/reviews/{reviewId}` | Deletes the caller's own review. |
| `GET /v2/reviews/{reviewId}/vote` | Vote counts and the caller's own vote. |
| `PUT /v2/reviews/{reviewId}/vote` | Upvotes (`1`) or downvotes (`-1`). Body: `value`. Your own review answers `403 CANNOT_VOTE_OWN_REVIEW`. |
| `DELETE /v2/reviews/{reviewId}/vote` | Removes the caller's vote and returns the new counts. |

Fields of a review:

| Field | Needed to create | Value |
|---|---|---|
| `facultyId` | Yes | Can't be changed later |
| `feedback` | Yes | Up to 2,000 characters |
| `criteria` | Yes | All four star ratings, see below |
| `course` | No | Up to 100 characters |
| `semester` | No | Up to 50 characters |

The four star ratings are whole numbers from 1 to 5:

| Field | Rates | 1 star | 5 stars |
|---|---|---|---|
| `teaching` | Teaching | Poor | Great |
| `grading` | Marks | Poor | Great |
| `approachability` | Behaviour | Poor | Great |
| `attendance` | Attendance | Very strict | Easy |

The server calculates the overall `rating` as the average of the four. Sending `rating` answers `400`. An edit that changes one star rating must send all four. A teacher's `criteriaAverages` has the average of each, and `avgRating` is the average of the overall ratings.

Older reviews have only an overall rating. It stands in for each missing star rating: exactly in the teacher's averages, and rounded to a whole star on the review. If v1 saved a separate teaching, behaviour or marks rating, that is used instead.

Example, `POST /v2/reviews`:

```json
{
  "facultyId": "demo-faculty",
  "feedback": "Explains well, but marks strictly.",
  "criteria": { "teaching": 5, "grading": 1, "approachability": 2, "attendance": 3 },
  "course": "Algebra"
}
```

It answers `201` with the review. `rating` is the calculated overall rating:

```json
{
  "id": "a75ab4ba-48a7-4e3c-822c-f20dd11ca81b",
  "facultyId": "demo-faculty",
  "author": { "id": "13aefb4a-3f28-4db8-b806-029ffecb74b4", "anonName": "Elegant Zebra" },
  "rating": 2.75,
  "feedback": "Explains well, but marks strictly.",
  "criteria": { "teaching": 5, "grading": 1, "attendance": 3, "approachability": 2 },
  "course": "Algebra",
  "createdAt": "2026-12-24T19:56:14.372Z",
  "updatedAt": "2026-12-24T19:56:14.372Z",
  "status": "published",
  "isMine": true,
  "replyCount": 0,
  "upvotes": 0,
  "downvotes": 0,
  "myVote": 0
}
```

To raise only the marks rating, `PATCH /v2/reviews/{reviewId}` with all four. The overall rating becomes 3.25:

```json
{ "criteria": { "teaching": 5, "grading": 3, "approachability": 2, "attendance": 3 } }
```

A request in the old style, with `rating` and no `criteria`, answers `400` with `"fields": { "criteria": "REQUIRED", "rating": "UNKNOWN_FIELD" }`.

A review appears at once and is then checked in the background. If the [AI check](moderation-model.md) flags it, its `status` becomes `hidden`. Text with banned words is refused straight away with `422 CONTENT_REJECTED`. Replies work the same way.

### Badges

The `author` of a review or reply has `badges`, a list of the earned ones with the highest level first, so the app can show the first few: `{ "type": "helpful", "level": 2 }`.

| `type` | Counts | Level 1 | Level 2 | Level 3 |
|---|---|---|---|---|
| `reviewer` | Published reviews | 3 | 10 | 25 |
| `helpful` | Karma, from votes on their reviews | 5 | 25 | 100 |
| `supporter` | Other students' reviews they replied to | 5 | 20 | 50 |
| `pioneer` | Teachers they were the first to review | 1 | 5 | 10 |
| `detailed` | Reviews of 150 characters or more | 3 | 10 | 25 |
| `regular` | Different months with a review | 3 | 6 | 12 |
| `favourite` | Upvotes minus downvotes on their best review | 5 | 15 | 40 |
| `conversation` | Different students who replied to their reviews | 5 | 20 | 50 |
| `guide` | Reviews that name the course | 3 | 10 | 25 |

The caller's own account lists all of them, with `count` and the `next` level's number, for showing progress. Nobody else sees the counts.

Karma is upvotes minus downvotes on published reviews, never below 0. In one day (UTC), one voter counts for at most 1 and all voters together for at most 10. Badges change at once, and a level is lost when the count drops below it. Hidden and deleted content doesn't count, and reviews from deleted accounts have no badges.

## Replies

| Endpoint | What it does |
|---|---|
| `GET /v2/reviews/{reviewId}/replies` | Replies to a review. Paged. |
| `POST /v2/reviews/{reviewId}/replies` | Replies to a review. Body: `text`, up to 1,000 characters. |
| `GET /v2/replies/{replyId}` | One reply. |
| `PATCH /v2/replies/{replyId}` | Edits the caller's own reply. Body: `text`. |
| `DELETE /v2/replies/{replyId}` | Deletes the caller's own reply. |

A reply can't be replied to.

## Bookmarks

| Endpoint | What it does |
|---|---|
| `GET /v2/me/bookmarks` | IDs of the teachers the caller saved, newest first. Paged. |
| `PUT /v2/me/bookmarks/{facultyId}` | Saves a teacher. No body. |
| `DELETE /v2/me/bookmarks/{facultyId}` | Removes a saved teacher. |

## Notifications

| Endpoint | What it does |
|---|---|
| `PUT /v2/me/devices` | Registers a phone for push notifications. Body: `token` (from Firebase Cloud Messaging). `403` until the account is created. Keeps the 10 newest phones. |
| `DELETE /v2/me/devices` | Unregisters it. Body: `token`. |
| `GET /v2/me/notification-preferences` | Which notifications the caller gets: `replies`, `upvotes`, `bookmarks`. All are on at first. |
| `PATCH /v2/me/notification-preferences` | Turns them on or off. Send only the ones to change. |

The app should register its token after every sign-in and whenever Firebase gives it a new one, and unregister it **before** signing out. Otherwise the next person on that phone gets the previous person's notifications.

| Channel | Sent when | Timing | `data` |
|---|---|---|---|
| `replies` | Someone replied to the caller's review | After about a minute | `type: reply`, `reviewId`, `facultyId` |
| `upvotes` | The caller's review was upvoted | At most hourly per review | `type: upvote`, `reviewId`, `facultyId` |
| `bookmarks` | A saved teacher has a new review | At most hourly per teacher | `type: bookmark`, `facultyId` |

The app creates these Android channels, with exactly these IDs, and uses `data` to open the right screen. Several events in that time become one notification. Pushes about the caller's own review don't name the teacher or quote the reply, because others can see a lock screen. Nobody is notified about people they blocked, or about content that is hidden or deleted by then.

## Safety

| Endpoint | What it does |
|---|---|
| `POST /v2/reports` | Reports a review, reply or user. Body: `targetType` (`review`, `reply`, `user`), `targetId`, `reason` (`harassment`, `personalInfo`, `falseInfo`, `spam`, `other`), optional `note` up to 1,000 characters. Reporting the same thing twice answers `409 ALREADY_REPORTED`. |
| `GET /v2/blocks` | Users the caller has blocked, newest first. Paged. |
| `PUT /v2/blocks/{userId}` | Blocks a user, so the caller no longer sees their reviews and replies. No body. |
| `DELETE /v2/blocks/{userId}` | Unblocks a user. |

A review or reply is hidden once 5 different users report it (`REPORT_HIDE_THRESHOLD` changes the number).

## Feedback

| Endpoint | What it does |
|---|---|
| `POST /v2/feedback` | Sends a suggestion or bug report about the app. Body: `category` (up to 50 characters), `message` (4,000), `appVersion` (50), `device` (200). |

## Admin

Only for accounts with the `admin` role, and only for their own university. Others get `403 FORBIDDEN`.

| Endpoint | What it does |
|---|---|
| `GET /v2/admin/faculty-suggestions` | Suggested teachers, oldest first. `status`: `pending` (default), `approved` or `rejected`. Paged. |
| `POST /v2/admin/faculty-suggestions/{suggestionId}/approve` | Adds the teacher. Body: `name` or `department` to correct them, or `{}`. |
| `POST /v2/admin/faculty-suggestions/{suggestionId}/reject` | Closes the suggestion without adding anyone. |

## Shared links

To share a teacher, the app sends `https://<server>/f/<facultyId>`. These addresses are for phones and browsers, need no sign-in, and aren't in the spec:

- `/f/{facultyId}` is a small web page for people without the app: the teacher's name, university and rating, and a Google Play link. It never shows reviews, and search engines are told not to list it.
- `/.well-known/assetlinks.json` lets the Android app from Google Play open `/f/` links directly. Debug builds need their key in `ANDROID_TEST_CERT_SHA256` ([settings](../worker/README.md#configuration)).
- `/.well-known/apple-app-site-association` does the same on iOS, and answers `404` until `APPLE_APP_ID` is set.

`/delete-account` is the page Google Play links to: how to delete an account, with or without the app, and what is kept. The app can link to it too.

The app's link filter must name the same server. A link shared from staging doesn't work on production.

## Errors

Every error has the same shape. Use `code` in the app, not `message`. `fields` appears only when specific fields are wrong.

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "...",
    "fields": { "criteria.teaching": "OUT_OF_RANGE" },
    "requestId": "..."
  }
}
```

| Status | Code | Meaning |
|---|---|---|
| `400` | `VALIDATION_FAILED` | The input is wrong. See `fields`. |
| `401` | `UNAUTHORIZED` | The token is missing, invalid or expired. |
| `403` | `EMAIL_NOT_VERIFIED` | The email address is not verified. |
| `403` | `UNIVERSITY_NOT_SUPPORTED` | The email doesn't belong to a supported university. |
| `403` | `PROVIDER_NOT_ALLOWED` | The university uses a different sign-in (Google or Microsoft). |
| `403` | `TERMS_REQUIRED` | The current terms must be accepted first. |
| `403` | `CANNOT_VOTE_OWN_REVIEW` | Voting on your own review. |
| `403` | `APP_CHECK_FAILED` | The `X-Firebase-AppCheck` token is missing or invalid. Only sent when the server has App Check on. |
| `403` | `FORBIDDEN` | The caller isn't allowed to do this. |
| `404` | `NOT_FOUND` | It doesn't exist, the caller can't see it, or the account isn't created yet. |
| `409` | `ALREADY_REVIEWED`, `ALREADY_REPORTED`, `ALREADY_SUGGESTED`, `FACULTY_EXISTS`, `ALREADY_DECIDED` | It was already done. |
| `422` | `CONTENT_REJECTED` | The text contains banned words. |
| `429` | `RATE_LIMITED` | Too many requests. Wait the seconds in `Retry-After`. See [Limits](#basics). |
| `500` | `INTERNAL_ERROR` | A server error. Report it with the `requestId`. |
| `503` | `SERVICE_UNAVAILABLE` | The database or sign-in check is unavailable. |

The spec also lists `BANNED` (#66). The server doesn't send it yet.
