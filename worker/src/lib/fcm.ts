import {
  createGoogleAccess,
  GOOGLE_TIMEOUT_MS,
  type ServiceAccount,
} from "./google-access";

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
  const access = createGoogleAccess(
    account,
    "https://www.googleapis.com/auth/firebase.messaging",
  );

  return async (token, { title, body, channel, tag, data }) => {
    const res = await fetch(
      `https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${await access.token()}`,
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
        signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
      },
    );
    if (res.ok) return true;
    if (res.status === 401) access.reset();
    const failure = (await res.json().catch(() => ({}))) as FcmError;
    if (isDeadToken(res.status, failure)) return false;
    const code =
      failure.error?.details?.find((detail) => detail.errorCode)?.errorCode ??
      failure.error?.status;
    // Google's message could quote the token, so it stays out of the logs.
    throw new Error(`FCM answered ${res.status} ${code ?? ""}`.trim());
  };
}
