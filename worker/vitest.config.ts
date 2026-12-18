import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      remoteBindings: false,
      miniflare: {
        bindings: { TEST_MIGRATIONS: await readD1Migrations("./migrations") },
      },
    })),
  ],
  test: {
    // The first request in a file cold-starts the Worker bundle; with every
    // file running in parallel that can pass the 5 s default.
    testTimeout: 15_000,
    // obscenity ships CommonJS behind an ESM wrapper; pre-bundle it like
    // wrangler's esbuild does.
    deps: { optimizer: { ssr: { enabled: true, include: ["obscenity"] } } },
  },
});
