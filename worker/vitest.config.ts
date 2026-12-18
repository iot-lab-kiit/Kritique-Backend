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
    // obscenity ships CommonJS behind an ESM wrapper; pre-bundle it like
    // wrangler's esbuild does.
    deps: { optimizer: { ssr: { enabled: true, include: ["obscenity"] } } },
  },
});
