import { importPKCS8, SignJWT } from "jose";
import { z } from "zod";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_TIMEOUT_MS = 10_000;

const serviceAccount = z.object({
  project_id: z.string().min(1),
  client_email: z.string().min(1),
  private_key: z.string().includes("PRIVATE KEY"),
});
export type ServiceAccount = z.infer<typeof serviceAccount>;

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

/** Access tokens for one Google API scope, kept in memory until they expire. */
export function createGoogleAccess(account: ServiceAccount, scope: string) {
  // The promise is kept, so calls at the same time share one sign-in.
  let access: Promise<string> | undefined;
  let expiresAt = 0;

  async function signIn() {
    const key = await importPKCS8(account.private_key, "RS256");
    const assertion = await new SignJWT({ scope })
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
      signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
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

  return {
    token() {
      if (!access || expiresAt <= Date.now()) {
        expiresAt = Number.POSITIVE_INFINITY;
        access = signIn().catch((error) => {
          access = undefined;
          throw error;
        });
      }
      return access;
    },
    /** Call it when Google refuses the token. */
    reset() {
      access = undefined;
    },
  };
}
