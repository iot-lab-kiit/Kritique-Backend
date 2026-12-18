import type { Context } from "hono";
import { z } from "zod";
import { apiError } from "../middleware/error";

// `?limit=&cursor=` as in openapi/v2.yaml (Limit, Cursor).
export const pageQuery = {
  limit: z
    .string()
    .regex(/^\d+$/)
    .transform(Number)
    .pipe(z.number().int().min(1).max(50))
    .optional(),
  cursor: z.string().min(1).max(512).optional(),
};

const toBase64Url = (text: string) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(text)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

// A cursor is the last row's sort key, tagged with the query it came from so
// it can't be replayed against a different list or sort.
export function encodeCursor(tag: string, key: readonly unknown[]) {
  return toBase64Url(JSON.stringify([tag, ...key]));
}

export function decodeCursor<T>(
  cursor: string,
  tag: string,
  key: z.ZodType<T>,
): T | null {
  if (!/^[A-Za-z0-9_-]+$/.test(cursor)) return null;
  try {
    const bytes = Uint8Array.from(
      atob(cursor.replace(/-/g, "+").replace(/_/g, "/")),
      (char) => char.charCodeAt(0),
    );
    const parsed: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    );
    if (!Array.isArray(parsed) || parsed[0] !== tag) return null;
    const result = key.safeParse(parsed.slice(1));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

// Callers fetch `limit + 1` rows; the extra row only signals another page.
export function toPage<T>(
  rows: T[],
  limit: number,
  tag: string,
  key: (row: T) => readonly unknown[],
) {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items,
    nextCursor:
      rows.length > limit && last ? encodeCursor(tag, key(last)) : null,
  };
}

export const invalidCursor = <E extends { Variables: { requestId: string } }>(
  c: Context<E>,
) =>
  apiError(c, 400, "VALIDATION_FAILED", "The cursor is invalid.", {
    cursor: "INVALID",
  });
