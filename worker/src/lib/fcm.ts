import { importPKCS8, SignJWT } from "jose";
import { z } from "zod";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const TIMEOUT_MS = 10_000;

const serviceAccount = z.object({
  project_id: z.string().min(1),
  client_email: z.string().min(1),
  private_key: z.string().includes("PRIVATE KEY"),
});
export type ServiceAccount = z.infer<typeof serviceAccount>;

export type Push = {
  title: string;
  body: string;
  /** Android notification channel, which the app creates. */
  channel: string;
  /** A later push with the same tag replaces this one on the phone. */
  tag: string;
  /** For the app, to open the right screen. */
  data: Record<string, string>;
};

/**
 * Sends to one phone. False when its token will never work again; rejects when
 * trying again later could help.
 */
export type PushSender = (token: string, push: Push) => Promise<boolean>;

/** Reads the base64 of a service account's JSON key file. */
export function parseServiceAccount(base64: string): ServiceAccount {
  try {
    return serviceAccount.parse(
      JSON.parse(Buffer.from(base64, "base64").toString("utf8")),
    );
  } catch {
    // The original error could quote part of the key.
    throw new Error("It must be the base64 of a service account JSON file.");
  }
}

type FcmError = {
  error?: {
    message?: string;
    status?: string;
    details?: {
      errorCode?: string;
      fieldViolations?: { field?: string }[];
    }[];
  };
};

// A 400 can also mean the message itself is wrong, so it only counts when it
// names the token. Otherwise one bad release could delete every phone.
function isDeadToken(status: number, { error }: FcmError) {
  const details = error?.details ?? [];
  if (status === 404) {
    return details.some((detail) => detail.errorCode === "UNREGISTERED");
  }
  return (
    status === 400 &&
    (/registration token/i.test(error?.message ?? "") ||
      details.some((detail) =>
        detail.fieldViolations?.some(({ field }) => field === "message.token"),
      ))
  );
}

/** Sends through the FCM HTTP v1 API. */
export function createFcm(account: ServiceAccount): PushSender {
  // The promise is kept, so phones sent to at the same time share one sign-in.
  let access: Promise<string> | undefined;
  let expiresAt = 0;

  async function signIn() {
    const key = await importPKCS8(account.private_key, "RS256");
    const assertion = await new SignJWT({ scope: SCOPE })
      .setProtectedHeader({ alg: "RS256", typ: "JWT" })
      .setIssuer(account.client_email)
      .setAudience(TOKEN_URL)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(key);
    const res = await fetch(TOKEN_URL, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Google sign-in answered ${res.status}`);
    const { access_token, expires_in } = (await res.json()) as {
      access_token: string;
      expires_in: number;
    };
    // Renewed a minute early.
    expiresAt = Date.now() + (expires_in - 60) * 1000;
    return access_token;
  }

  function accessToken() {
    if (!access || expiresAt <= Date.now()) {
      expiresAt = Number.POSITIVE_INFINITY;
      access = signIn().catch((error) => {
        access = undefined;
        throw error;
      });
    }
    return access;
  }

  return async (token, { title, body, channel, tag, data }) => {
    const res = await fetch(
      `https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${await accessToken()}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          message: {
            token,
            notification: { title, body },
            data,
            android: {
              ttl: "86400s",
              notification: { channel_id: channel, tag },
            },
          },
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );
    if (res.ok) return true;
    if (res.status === 401) access = undefined;
    const failure = (await res.json().catch(() => ({}))) as FcmError;
    if (isDeadToken(res.status, failure)) return false;
    const code =
      failure.error?.details?.find((detail) => detail.errorCode)?.errorCode ??
      failure.error?.status;
    // Google's message could quote the token, so it stays out of the logs.
    throw new Error(`FCM answered ${res.status} ${code ?? ""}`.trim());
  };
}
