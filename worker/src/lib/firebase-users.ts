import {
  createGoogleAccess,
  GOOGLE_TIMEOUT_MS,
  type ServiceAccount,
} from "./google-access";

/** Deletes a sign-in record. Resolves when it is gone, also if it already was. */
export type FirebaseUserDeleter = (uid: string) => Promise<void>;

export function createFirebaseUserDeleter(
  account: ServiceAccount,
): FirebaseUserDeleter {
  const access = createGoogleAccess(
    account,
    "https://www.googleapis.com/auth/identitytoolkit",
  );
  return async (uid) => {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/projects/${account.project_id}/accounts:delete`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${await access.token()}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ localId: uid }),
        signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
      },
    );
    if (res.ok) return;
    if (res.status === 401) access.reset();
    const body = (await res.json().catch(() => ({}))) as {
      error?: { message?: string; status?: string };
    };
    if (body.error?.message?.startsWith("USER_NOT_FOUND")) return;
    throw new Error(
      `Firebase answered ${res.status} ${body.error?.status ?? ""}`.trim(),
    );
  };
}
