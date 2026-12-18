import dotenv from "dotenv";
import type { NextFunction, Response } from "express";
import { createResponse } from "../../response";
import type { NewRequest } from "../@types/express";
import {
  EMAIL_NOT_ALLOWED,
  INVALID_TOKEN,
  TOKEN_REQUIRED,
  UNAUTHORIZED,
  VERSION_MISMATCH,
} from "../constants/statusCode";
import { firebaseAuth } from "../lib/firebase-admin";

dotenv.config();

export function assertAuthConfiguration() {
  if (
    process.env.NODE_ENV === "production" &&
    process.env.ACCESS_TOKEN_DISABLED === "true"
  ) {
    throw new Error("ACCESS_TOKEN_DISABLED cannot be enabled in production");
  }
}

type AuthMode = "legacy" | "account" | "admin";

function authenticate(mode: AuthMode) {
  return async (req: NewRequest, res: Response, next: NextFunction) => {
    if (
      mode !== "admin" &&
      process.env.ENFORCE_APP_VERSION === "true" &&
      req.headers.version !== process.env.APP_VERSION
    ) {
      return res.send(createResponse(VERSION_MISMATCH, null));
    }

    if (
      mode === "legacy" &&
      process.env.NODE_ENV !== "production" &&
      process.env.ACCESS_TOKEN_DISABLED === "true"
    ) {
      return next();
    }

    const token = /^Bearer ([^\s,]+)$/i.exec(
      req.headers.authorization ?? "",
    )?.[1];
    if (!token) {
      return res
        .status(mode === "legacy" ? 200 : 401)
        .send(createResponse(TOKEN_REQUIRED, null));
    }

    try {
      req.user = await firebaseAuth.verifyIdToken(token, mode !== "legacy");
    } catch {
      return res
        .status(mode === "legacy" ? 200 : 401)
        .send(createResponse(INVALID_TOKEN, null));
    }

    if (mode === "admin") {
      // The stored v1 role was formerly client-supplied. Only a verified
      // Firebase custom claim can grant administrator access.
      if (req.user.admin !== true) {
        return res.status(403).send(createResponse(UNAUTHORIZED, null));
      }
    } else if (process.env.ALLOW_KIIT_ONLY === "true") {
      const email = req.user.email ?? "";
      if (!/^\d+@kiit\.ac\.in$/.test(email)) {
        return res
          .status(mode === "legacy" ? 200 : 403)
          .send(createResponse(EMAIL_NOT_ALLOWED, null));
      }
    }
    next();
  };
}

export const authToken = authenticate("legacy");
export const requireAccountAuth = authenticate("account");
export const requireAdmin = authenticate("admin");
