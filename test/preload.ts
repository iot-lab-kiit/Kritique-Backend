// Runs before every test file (bunfig.toml). firebase-admin parses the service-account key at
// import time, so tests get a throwaway key instead of real credentials. No network calls.
import { generateKeyPairSync } from "node:crypto";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

process.env.FIREBASE_PROJECT_ID = "kritique-test";
process.env.FIREBASE_CLIENT_EMAIL =
  "test@kritique-test.iam.gserviceaccount.com";
process.env.FIREBASE_PRIVATE_KEY = privateKey
  .export({ type: "pkcs8", format: "pem" })
  .toString();
process.env.ACCESS_TOKEN_DISABLED = "false";
process.env.ENFORCE_APP_VERSION = "false";
process.env.CORS_ALLOWED_ORIGINS = "https://app.example";
process.env.TRUSTED_PROXY_NETWORKS = "";
