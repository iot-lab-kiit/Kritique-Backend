import {
  afterAll,
  beforeAll,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { DecodedIdToken } from "firebase-admin/auth";
import { Types } from "mongoose";
import { createApp } from "../app";
import { firebaseAuth } from "../src/lib/firebase-admin";
import FacultyModel from "../src/model/faculty";
import ReviewModel from "../src/model/review";
import UserModel from "../src/model/user";

const uid = "demo-user";
const id = "507f1f77bcf86cd799439011";
const ownerId = new Types.ObjectId("507f1f77bcf86cd799439012");
let server: Server;
let base: string;

beforeAll(() => {
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => server.close());

function mockIdentity(extra: Partial<DecodedIdToken> = {}) {
  return spyOn(firebaseAuth, "verifyIdToken").mockResolvedValue({
    uid,
    sub: uid,
    email: "123@kiit.ac.in",
    email_verified: true,
    ...extra,
  } as DecodedIdToken);
}

const authHeaders = { Authorization: "Bearer demo" };

describe("v1 security", () => {
  test.each(["/faculty", "/review"])(
    "requires authentication on %s",
    async (path) => {
      const res = await fetch(base + path);
      expect(res.status).toBe(401);
    },
  );

  test("requires a Firebase admin claim, including for an existing client-supplied role", async () => {
    const auth = mockIdentity({ role: "admin" });
    try {
      const res = await fetch(base + "/faculty", { headers: authHeaders });
      expect(res.status).toBe(403);
      expect(auth).toHaveBeenCalledWith("demo", true);
    } finally {
      auth.mockRestore();
    }
  });

  test("a trusted admin reaches validated HTML routes", async () => {
    const auth = mockIdentity({ admin: true });
    try {
      const res = await fetch(base + "/faculty/not-an-id", {
        headers: authHeaders,
      });
      expect(res.status).toBe(400);
    } finally {
      auth.mockRestore();
    }
  });

  test("rejects a deletion for a different uid without touching Mongo or Firebase", async () => {
    const auth = mockIdentity();
    const mongoDelete = spyOn(UserModel, "findOneAndDelete");
    const firebaseDelete = spyOn(firebaseAuth, "deleteUser");
    try {
      const res = await fetch(base + "/authenticate/other-user", {
        method: "DELETE",
        headers: authHeaders,
      });
      expect(res.status).toBe(403);
      expect(auth).toHaveBeenCalledWith("demo", true);
      expect(mongoDelete).not.toHaveBeenCalled();
      expect(firebaseDelete).not.toHaveBeenCalled();
    } finally {
      auth.mockRestore();
      mongoDelete.mockRestore();
      firebaseDelete.mockRestore();
    }
  });

  test("checks the caller's uid for self-deletion", async () => {
    const auth = mockIdentity();
    const mongoDelete = spyOn(UserModel, "findOneAndDelete").mockResolvedValue(
      null,
    );
    try {
      const res = await fetch(base + "/authenticate/" + uid, {
        method: "DELETE",
        headers: authHeaders,
      });
      expect(res.status).toBe(200);
      expect(mongoDelete).toHaveBeenCalledWith({ uid });
      expect((await res.json()).status).toBe(204);
    } finally {
      auth.mockRestore();
      mongoDelete.mockRestore();
    }
  });

  test("rejects client attempts to register an admin", async () => {
    const auth = mockIdentity();
    try {
      const res = await fetch(base + "/authenticate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: "Bearer demo", role: "admin" }),
      });
      expect(res.status).toBe(403);
      expect(auth).not.toHaveBeenCalled();
    } finally {
      auth.mockRestore();
    }
  });

  test.each([6, 0, true, { $gt: 0 }])(
    "rejects invalid review rating %p before database access",
    async (rating) => {
      const auth = mockIdentity();
      const query = spyOn(UserModel, "findOne");
      try {
        const res = await fetch(base + "/reviews", {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({
            createdFor: id,
            rating,
            feedback: "Sample feedback",
          }),
        });
        expect(res.status).toBe(400);
        expect((await res.json()).status).toBe(400);
        expect(query).not.toHaveBeenCalled();
      } finally {
        auth.mockRestore();
        query.mockRestore();
      }
    },
  );

  test("accepts the existing Android review shape and validates before database access", async () => {
    const auth = mockIdentity();
    const user = spyOn(UserModel, "findOne").mockResolvedValue(null);
    try {
      const res = await fetch(base + "/reviews", {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          createdFor: id,
          createdBy: "legacy-client-uid",
          rating: 4.5,
          feedback: "Useful feedback",
        }),
      });
      expect(res.status).toBe(200);
      expect((await res.json()).status).toBe(204);
      expect(user).toHaveBeenCalledWith({ uid });
    } finally {
      auth.mockRestore();
      user.mockRestore();
    }
  });

  test("returns 400 for malformed JSON", async () => {
    const res = await fetch(base + "/reviews", {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: "{",
    });
    expect(res.status).toBe(400);
    expect((await res.json()).status).toBe(400);
  });

  test.each([
    "/faculties?name[$ne]=x",
    "/faculties?limit=9999",
    "/reviews?createdBy[$ne]=x",
    "/reviews?limit=0",
    "/faculties/not-an-id",
  ])("rejects malformed query/params on %s", async (path) => {
    const auth = mockIdentity();
    try {
      const res = await fetch(base + path, { headers: authHeaders });
      expect(res.status).toBe(400);
    } finally {
      auth.mockRestore();
    }
  });

  test("lists all reviews with only the author's anonymous name", async () => {
    const auth = mockIdentity();
    const populate = mock(() => query);
    const query = {
      limit: () => query,
      skip: () => query,
      select: () => query,
      sort: () => query,
      populate,
      // biome-ignore lint/suspicious/noThenProperty: the controller awaits a Mongoose query.
      then: (resolve: (value: unknown[]) => unknown) =>
        resolve([{ feedback: "Example" }]),
    };
    const find = spyOn(ReviewModel, "find").mockReturnValue(
      query as unknown as ReturnType<typeof ReviewModel.find>,
    );
    try {
      const res = await fetch(`${base}/reviews`, { headers: authHeaders });
      expect(res.status).toBe(200);
      expect((await res.json()).status).toBe(200);
      expect(find).toHaveBeenCalledWith({});
      expect(populate).toHaveBeenCalledWith({
        path: "createdBy",
        select: "anon_name -_id",
      });
    } finally {
      auth.mockRestore();
      find.mockRestore();
    }
  });

  test("lists a faculty's reviews with only the author's anonymous name", async () => {
    const auth = mockIdentity();
    const reviewDoc = new ReviewModel({
      createdBy: ownerId,
      createdFor: id,
      rating: 4,
      feedback: "Example",
    });
    const facultyDoc = new FacultyModel({ _id: id, name: "Demo" });
    const populate = spyOn(facultyDoc, "populate").mockResolvedValue(
      facultyDoc,
    );
    const faculty = spyOn(FacultyModel, "findById").mockResolvedValue(
      facultyDoc,
    );
    const count = spyOn(ReviewModel, "countDocuments").mockResolvedValue(
      1 as never,
    );
    const query = {
      limit: () => query,
      skip: () => query,
      sort: () => Promise.resolve([reviewDoc]),
    };
    const find = spyOn(ReviewModel, "find").mockReturnValue(
      query as unknown as ReturnType<typeof ReviewModel.find>,
    );
    try {
      const res = await fetch(`${base}/reviews/${id}`, {
        headers: authHeaders,
      });
      expect(res.status).toBe(200);
      expect((await res.json()).status).toBe(200);
      expect(populate).toHaveBeenCalledWith(
        expect.objectContaining({
          path: "reviewList",
          populate: { path: "createdBy", select: "anon_name -_id" },
        }),
      );
    } finally {
      for (const spy of [auth, populate, faculty, count, find]) {
        spy.mockRestore();
      }
    }
  });

  test("rejects filtering reviews by author before database access", async () => {
    const auth = mockIdentity();
    const find = spyOn(ReviewModel, "find");
    try {
      const res = await fetch(`${base}/reviews?createdBy=${ownerId}`, {
        headers: authHeaders,
      });
      expect(res.status).toBe(400);
      expect(find).not.toHaveBeenCalled();
    } finally {
      auth.mockRestore();
      find.mockRestore();
    }
  });

  test("rejects attempts to read another user's history", async () => {
    const auth = mockIdentity();
    try {
      const res = await fetch(base + "/reviews/other-user/history", {
        headers: authHeaders,
      });
      expect(res.status).toBe(403);
    } finally {
      auth.mockRestore();
    }
  });

  test.each(["PUT", "DELETE"])(
    "prevents %s on another author's review before writes",
    async (method) => {
      const auth = mockIdentity();
      const review = spyOn(ReviewModel, "findById").mockResolvedValue(
        new ReviewModel({
          createdBy: ownerId,
          createdFor: id,
          rating: 4,
          feedback: "Example",
        }),
      );
      const user = spyOn(UserModel, "findOne").mockReturnValue({
        select: async () => ({ _id: new Types.ObjectId() }),
      } as unknown as ReturnType<typeof UserModel.findOne>);
      const faculty = spyOn(FacultyModel, "findById");
      try {
        const res = await fetch(base + "/reviews/" + id, {
          method,
          headers: { ...authHeaders, "Content-Type": "application/json" },
          ...(method === "PUT" ? { body: JSON.stringify({ rating: 5 }) } : {}),
        });
        expect(res.status).toBe(403);
        expect(faculty).not.toHaveBeenCalled();
      } finally {
        auth.mockRestore();
        review.mockRestore();
        user.mockRestore();
        faculty.mockRestore();
      }
    },
  );

  test("allows the owner to update a validated review and recalculate aggregates", async () => {
    const auth = mockIdentity();
    const reviewDoc = new ReviewModel({
      createdBy: ownerId,
      createdFor: id,
      rating: 4,
      feedback: "Example",
    });
    const facultyDoc = new FacultyModel({
      _id: id,
      name: "Demo",
      avgRating: 4,
      totalRatings: 1,
    });
    const review = spyOn(ReviewModel, "findById").mockResolvedValue(reviewDoc);
    const save = spyOn(reviewDoc, "save").mockResolvedValue(reviewDoc);
    const user = spyOn(UserModel, "findOne").mockReturnValue({
      select: async () => ({ _id: ownerId }),
    } as unknown as ReturnType<typeof UserModel.findOne>);
    const faculty = spyOn(FacultyModel, "findById").mockResolvedValue(
      facultyDoc,
    );
    const update = spyOn(FacultyModel, "findByIdAndUpdate").mockResolvedValue(
      facultyDoc,
    );
    const averages = spyOn(ReviewModel, "find").mockResolvedValue([reviewDoc]);
    try {
      const res = await fetch(base + "/reviews/" + reviewDoc.id, {
        method: "PUT",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ rating: 5 }),
      });
      expect(res.status).toBe(200);
      expect((await res.json()).status).toBe(203);
      expect(save).toHaveBeenCalledTimes(1);
      expect(reviewDoc.rating).toBe(5);
      expect(update).toHaveBeenCalledWith(
        id,
        expect.objectContaining({ avgRating: 5 }),
        { returnDocument: "after" },
      );
      expect(averages).toHaveBeenCalledWith({ createdFor: facultyDoc._id });
    } finally {
      for (const spy of [auth, review, save, user, faculty, update, averages]) {
        spy.mockRestore();
      }
    }
  });

  test("sends Helmet security headers", async () => {
    const res = await fetch(base);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toContain(
      "default-src 'self'",
    );
  });

  test("refuses to initialize the app with production auth bypass", () => {
    const child = Bun.spawnSync(
      [Bun.which("bun") ?? "bun", "-e", 'await import("./app")'],
      {
        env: {
          ...process.env,
          NODE_ENV: "production",
          ACCESS_TOKEN_DISABLED: "true",
        },
      },
    );
    expect(child.exitCode).not.toBe(0);
    expect(child.stderr.toString()).toContain(
      "ACCESS_TOKEN_DISABLED cannot be enabled in production",
    );
  });
});
