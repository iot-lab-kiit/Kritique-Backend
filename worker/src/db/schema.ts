import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

const utcNow = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;
const createdAt = () => text("created_at").notNull().default(utcNow);
const updatedAt = () => text("updated_at").notNull().default(utcNow);
const id = () => text("id").primaryKey();
const count = (name: string) => integer(name).notNull().default(0);

export const universities = sqliteTable(
  "universities",
  {
    id: id(),
    slug: text("slug").notNull().unique(),
    name: text("name").notNull(),
    shortName: text("short_name").notNull(),
    logoUrl: text("logo_url"),
    providers: text("providers", { mode: "json" })
      .$type<("google" | "microsoft")[]>()
      .notNull(),
    status: text("status", { enum: ["active", "inactive"] })
      .notNull()
      .default("active"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      "universities_status_check",
      sql`${t.status} in ('active','inactive')`,
    ),
  ],
);

const universityId = () =>
  text("university_id")
    .notNull()
    .references(() => universities.id);

export const universityDomains = sqliteTable(
  "university_domains",
  {
    domain: text("domain").primaryKey(),
    universityId: universityId(),
  },
  (t) => [
    index("university_domains_university_idx").on(t.universityId),
    check(
      "university_domains_lowercase_check",
      sql`${t.domain} = lower(${t.domain}) and length(${t.domain}) > 0`,
    ),
  ],
);

// Primary keys remain opaque text to preserve migrated Mongo ObjectIds. The
// tenant/id unique pairs let related rows enforce same-university ownership.
export const users = sqliteTable(
  "users",
  {
    id: id(),
    universityId: universityId(),
    firebaseUid: text("firebase_uid").notNull().unique(),
    name: text("name").notNull(),
    anonName: text("anon_name").notNull(),
    email: text("email"),
    photoUrl: text("photo_url"),
    role: text("role", { enum: ["user", "admin"] })
      .notNull()
      .default("user"),
    termsVersion: text("terms_version"),
    termsAcceptedAt: text("terms_accepted_at"),
    // Reputation, kept by src/lib/reputation.ts.
    karma: count("karma"),
    notifyReplies: integer("notify_replies", { mode: "boolean" })
      .notNull()
      .default(true),
    notifyUpvotes: integer("notify_upvotes", { mode: "boolean" })
      .notNull()
      .default(true),
    notifyBookmarks: integer("notify_bookmarks", { mode: "boolean" })
      .notNull()
      .default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("users_tenant_id_unique").on(t.universityId, t.id),
    check("users_role_check", sql`${t.role} in ('user','admin')`),
  ],
);

export const faculty = sqliteTable(
  "faculty",
  {
    id: id(),
    universityId: universityId(),
    name: text("name").notNull(),
    department: text("department"),
    photoUrl: text("photo_url"),
    experience: real("experience"),
    avgRating: real("avg_rating").notNull().default(0),
    totalRatings: count("total_ratings"),
    teachingSum: count("teaching_sum"),
    teachingCount: count("teaching_count"),
    gradingSum: count("grading_sum"),
    gradingCount: count("grading_count"),
    attendanceSum: count("attendance_sum"),
    attendanceCount: count("attendance_count"),
    approachabilitySum: count("approachability_sum"),
    approachabilityCount: count("approachability_count"),
    bayesianRating: real("bayesian_rating").notNull().default(0),
    // Kept by src/jobs/trending.ts. Only meaningful compared with others.
    trendingScore: real("trending_score").notNull().default(0),
    likes: count("likes"),
    dislikes: count("dislikes"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("faculty_tenant_id_unique").on(t.universityId, t.id),
    index("faculty_university_name_idx").on(t.universityId, t.name, t.id),
    check(
      "faculty_rating_check",
      sql`${t.avgRating} between 0 and 5 and ${t.bayesianRating} between 0 and 5`,
    ),
    check(
      "faculty_counts_check",
      sql`${t.totalRatings} >= 0
      and ${t.likes} >= 0
      and ${t.dislikes} >= 0
      and ${t.teachingCount} >= 0
      and ${t.teachingSum} between ${t.teachingCount} and 5 * ${t.teachingCount}
      and ${t.gradingCount} >= 0
      and ${t.gradingSum} between ${t.gradingCount} and 5 * ${t.gradingCount}
      and ${t.attendanceCount} >= 0
      and ${t.attendanceSum} between ${t.attendanceCount} and 5 * ${t.attendanceCount}
      and ${t.approachabilityCount} >= 0
      and ${t.approachabilitySum} between ${t.approachabilityCount} and 5 * ${t.approachabilityCount}`,
    ),
  ],
);

// Missing faculty members students ask for. An admin's approval adds one to
// `faculty`. `name_key` is the name as compared for duplicates.
export const facultySuggestions = sqliteTable(
  "faculty_suggestions",
  {
    id: id(),
    universityId: universityId(),
    userId: text("user_id").notNull(),
    name: text("name").notNull(),
    nameKey: text("name_key").notNull(),
    department: text("department"),
    status: text("status", { enum: ["pending", "approved", "rejected"] })
      .notNull()
      .default("pending"),
    // Plain ids, so the record outlives the admin and the faculty member.
    facultyId: text("faculty_id"),
    decidedBy: text("decided_by"),
    decidedAt: text("decided_at"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("faculty_suggestions_pending_unique")
      .on(t.universityId, t.nameKey)
      .where(sql`status = 'pending'`),
    index("faculty_suggestions_list_idx").on(
      t.universityId,
      t.status,
      t.createdAt,
      t.id,
    ),
    index("faculty_suggestions_user_idx").on(t.userId, t.createdAt),
    foreignKey({
      columns: [t.universityId, t.userId],
      foreignColumns: [users.universityId, users.id],
    }).onDelete("cascade"),
    check(
      "faculty_suggestions_status_check",
      sql`${t.status} in ('pending','approved','rejected')`,
    ),
  ],
);

const moderationStatuses = [
  "pending",
  "published",
  "hidden",
  "rejected",
] as const;
const moderationStatus = () =>
  text("status", { enum: moderationStatuses }).notNull().default("pending");

export const reviews = sqliteTable(
  "reviews",
  {
    id: id(),
    universityId: universityId(),
    userId: text("user_id").notNull(),
    facultyId: text("faculty_id").notNull(),
    rating: real("rating").notNull(),
    feedback: text("feedback"),
    maskedFeedback: text("masked_feedback"),
    teaching: integer("teaching"),
    grading: integer("grading"),
    attendance: integer("attendance"),
    approachability: integer("approachability"),
    // Preserve old category values without conflating their meaning with v2 criteria.
    legacyTeachingRating: real("legacy_teaching_rating"),
    legacyBehaviourRating: real("legacy_behaviour_rating"),
    legacyMarksRating: real("legacy_marks_rating"),
    course: text("course"),
    semester: text("semester"),
    status: moderationStatus(),
    upvotes: count("upvotes"),
    downvotes: count("downvotes"),
    replyCount: count("reply_count"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("reviews_tenant_id_unique").on(t.universityId, t.id),
    uniqueIndex("reviews_user_faculty_unique").on(t.userId, t.facultyId),
    index("reviews_faculty_created_idx").on(t.facultyId, t.createdAt, t.id),
    index("reviews_user_created_idx").on(t.userId, t.createdAt, t.id),
    foreignKey({
      columns: [t.universityId, t.userId],
      foreignColumns: [users.universityId, users.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.universityId, t.facultyId],
      foreignColumns: [faculty.universityId, faculty.id],
    }).onDelete("cascade"),
    check("reviews_rating_check", sql`${t.rating} between 1 and 5`),
    check(
      "reviews_criteria_check",
      sql`(${t.teaching} is null
      or (typeof(${t.teaching}) = 'integer'
      and ${t.teaching} between 1 and 5))
      and (${t.grading} is null
      or (typeof(${t.grading}) = 'integer'
      and ${t.grading} between 1 and 5))
      and (${t.attendance} is null
      or (typeof(${t.attendance}) = 'integer'
      and ${t.attendance} between 1 and 5))
      and (${t.approachability} is null
      or (typeof(${t.approachability}) = 'integer'
      and ${t.approachability} between 1 and 5))`,
    ),
    check(
      "reviews_status_check",
      sql`${t.status} in ('pending','published','hidden','rejected')`,
    ),
    check(
      "reviews_counts_check",
      sql`${t.upvotes} >= 0 and ${t.downvotes} >= 0 and ${t.replyCount} >= 0`,
    ),
  ],
);

export const votes = sqliteTable(
  "votes",
  {
    universityId: universityId(),
    userId: text("user_id").notNull(),
    reviewId: text("review_id").notNull(),
    value: integer("value").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.reviewId] }),
    index("votes_review_idx").on(t.reviewId),
    foreignKey({
      columns: [t.universityId, t.userId],
      foreignColumns: [users.universityId, users.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.universityId, t.reviewId],
      foreignColumns: [reviews.universityId, reviews.id],
    }).onDelete("cascade"),
    check("votes_value_check", sql`${t.value} in (-1, 1)`),
  ],
);

export const replies = sqliteTable(
  "replies",
  {
    id: id(),
    universityId: universityId(),
    reviewId: text("review_id").notNull(),
    userId: text("user_id").notNull(),
    text: text("text").notNull(),
    maskedText: text("masked_text"),
    status: moderationStatus(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("replies_tenant_id_unique").on(t.universityId, t.id),
    index("replies_review_created_idx").on(t.reviewId, t.createdAt, t.id),
    index("replies_user_idx").on(t.userId),
    foreignKey({
      columns: [t.universityId, t.userId],
      foreignColumns: [users.universityId, users.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.universityId, t.reviewId],
      foreignColumns: [reviews.universityId, reviews.id],
    }).onDelete("cascade"),
    check(
      "replies_status_check",
      sql`${t.status} in ('pending','published','hidden','rejected')`,
    ),
  ],
);

// One AI check per review or reply, holding its latest result. The text isn't
// copied here. `run_at` is when a queued check is next due.
export const moderationJobs = sqliteTable(
  "moderation_jobs",
  {
    id: id(),
    universityId: universityId(),
    reviewId: text("review_id"),
    replyId: text("reply_id"),
    status: text("status", { enum: ["queued", "allowed", "flagged"] })
      .notNull()
      .default("queued"),
    category: text("category"),
    attempts: count("attempts"),
    runAt: text("run_at").notNull().default(utcNow),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("moderation_jobs_review_unique").on(t.reviewId),
    uniqueIndex("moderation_jobs_reply_unique").on(t.replyId),
    index("moderation_jobs_due_idx").on(t.status, t.runAt),
    foreignKey({
      columns: [t.universityId, t.reviewId],
      foreignColumns: [reviews.universityId, reviews.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.universityId, t.replyId],
      foreignColumns: [replies.universityId, replies.id],
    }).onDelete("cascade"),
    check(
      "moderation_jobs_target_check",
      sql`(${t.reviewId} is null) <> (${t.replyId} is null)`,
    ),
    check(
      "moderation_jobs_status_check",
      sql`${t.status} in ('queued','allowed','flagged')`,
    ),
  ],
);

// The latest AI summary per faculty member. A null part had too little to go
// on. `review_ids` are the reviews that existed when it was written.
export const facultySummaries = sqliteTable(
  "faculty_summaries",
  {
    facultyId: text("faculty_id").primaryKey(),
    universityId: universityId(),
    teaching: text("teaching"),
    marking: text("marking"),
    strictness: text("strictness"),
    // `hidden`: the AI check flagged the summary itself.
    status: text("status", { enum: ["published", "hidden"] }).notNull(),
    model: text("model").notNull(),
    reviewIds: text("review_ids", { mode: "json" }).$type<string[]>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      columns: [t.universityId, t.facultyId],
      foreignColumns: [faculty.universityId, faculty.id],
    }).onDelete("cascade"),
    check(
      "faculty_summaries_status_check",
      sql`${t.status} in ('published','hidden')`,
    ),
  ],
);

export const reports = sqliteTable(
  "reports",
  {
    id: id(),
    universityId: universityId(),
    reporterId: text("reporter_id").notNull(),
    targetType: text("target_type", {
      enum: ["review", "reply", "user"],
    }).notNull(),
    targetReviewId: text("target_review_id"),
    targetReplyId: text("target_reply_id"),
    targetUserId: text("target_user_id"),
    reason: text("reason", {
      enum: ["harassment", "personalInfo", "falseInfo", "spam", "other"],
    }).notNull(),
    note: text("note"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("reports_reporter_review_unique").on(
      t.reporterId,
      t.targetReviewId,
    ),
    uniqueIndex("reports_reporter_reply_unique").on(
      t.reporterId,
      t.targetReplyId,
    ),
    uniqueIndex("reports_reporter_user_unique").on(
      t.reporterId,
      t.targetUserId,
    ),
    index("reports_review_idx").on(t.targetReviewId),
    index("reports_reply_idx").on(t.targetReplyId),
    index("reports_user_idx").on(t.targetUserId),
    foreignKey({
      columns: [t.universityId, t.reporterId],
      foreignColumns: [users.universityId, users.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.universityId, t.targetReviewId],
      foreignColumns: [reviews.universityId, reviews.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.universityId, t.targetReplyId],
      foreignColumns: [replies.universityId, replies.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.universityId, t.targetUserId],
      foreignColumns: [users.universityId, users.id],
    }).onDelete("cascade"),
    check(
      "reports_target_check",
      sql`(${t.targetType} = 'review'
      and ${t.targetReviewId} is not null
      and ${t.targetReplyId} is null
      and ${t.targetUserId} is null)
      or (${t.targetType} = 'reply'
      and ${t.targetReviewId} is null
      and ${t.targetReplyId} is not null
      and ${t.targetUserId} is null)
      or (${t.targetType} = 'user'
      and ${t.targetReviewId} is null
      and ${t.targetReplyId} is null
      and ${t.targetUserId} is not null)`,
    ),
    check(
      "reports_reason_check",
      sql`${t.reason} in ('harassment','personalInfo','falseInfo','spam','other')`,
    ),
  ],
);

export const blocks = sqliteTable(
  "blocks",
  {
    universityId: universityId(),
    userId: text("user_id").notNull(),
    blockedUserId: text("blocked_user_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.blockedUserId] }),
    index("blocks_blocked_user_idx").on(t.blockedUserId),
    foreignKey({
      columns: [t.universityId, t.userId],
      foreignColumns: [users.universityId, users.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.universityId, t.blockedUserId],
      foreignColumns: [users.universityId, users.id],
    }).onDelete("cascade"),
    check("blocks_self_check", sql`${t.userId} <> ${t.blockedUserId}`),
  ],
);

export const devices = sqliteTable(
  "devices",
  {
    token: text("token").primaryKey(),
    universityId: universityId(),
    userId: text("user_id").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("devices_user_idx").on(t.userId),
    foreignKey({
      columns: [t.universityId, t.userId],
      foreignColumns: [users.universityId, users.id],
    }).onDelete("cascade"),
  ],
);

// Firebase sign-in records of deleted accounts, until src/jobs/firebase-deletions.ts
// has deleted them.
export const firebaseDeletions = sqliteTable("firebase_deletions", {
  uid: text("uid").primaryKey(),
  attempts: count("attempts"),
  runAt: text("run_at").notNull().default(utcNow),
});

// Push notifications waiting to be sent (src/jobs/notify.ts). One row per
// recipient, type and target, so activity in the meantime joins it. The target
// is the recipient's review (`reply`, `upvote`) or a saved teacher (`bookmark`).
// `created_at` is when the first activity happened.
export const notificationJobs = sqliteTable(
  "notification_jobs",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type", { enum: ["reply", "upvote", "bookmark"] }).notNull(),
    targetId: text("target_id").notNull(),
    attempts: count("attempts"),
    runAt: text("run_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.type, t.targetId] }),
    index("notification_jobs_run_at_idx").on(t.runAt),
    check(
      "notification_jobs_type_check",
      sql`${t.type} in ('reply','upvote','bookmark')`,
    ),
  ],
);

export const feedback = sqliteTable(
  "feedback",
  {
    id: id(),
    universityId: universityId(),
    userId: text("user_id").notNull(),
    category: text("category").notNull(),
    message: text("message").notNull(),
    appVersion: text("app_version").notNull(),
    device: text("device").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("feedback_user_idx").on(t.userId),
    index("feedback_university_created_idx").on(t.universityId, t.createdAt),
    foreignKey({
      columns: [t.universityId, t.userId],
      foreignColumns: [users.universityId, users.id],
    }).onDelete("cascade"),
  ],
);

export const bookmarks = sqliteTable(
  "bookmarks",
  {
    universityId: universityId(),
    userId: text("user_id").notNull(),
    facultyId: text("faculty_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.facultyId] }),
    index("bookmarks_user_created_idx").on(t.userId, t.createdAt, t.facultyId),
    index("bookmarks_faculty_idx").on(t.facultyId),
    foreignKey({
      columns: [t.universityId, t.userId],
      foreignColumns: [users.universityId, users.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.universityId, t.facultyId],
      foreignColumns: [faculty.universityId, faculty.id],
    }).onDelete("cascade"),
  ],
);

export const facultyReactions = sqliteTable(
  "faculty_reactions",
  {
    universityId: universityId(),
    userId: text("user_id").notNull(),
    facultyId: text("faculty_id").notNull(),
    type: text("type", { enum: ["like", "dislike"] }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.facultyId] }),
    index("faculty_reactions_faculty_idx").on(t.facultyId),
    foreignKey({
      columns: [t.universityId, t.userId],
      foreignColumns: [users.universityId, users.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.universityId, t.facultyId],
      foreignColumns: [faculty.universityId, faculty.id],
    }).onDelete("cascade"),
    check("faculty_reactions_type_check", sql`${t.type} in ('like','dislike')`),
  ],
);
