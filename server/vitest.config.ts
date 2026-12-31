import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@syncdaw/shared": fileURLToPath(new URL("../shared/src/index.ts", import.meta.url)) } },
  test: { globalSetup: "./test/setup.ts", testTimeout: 20_000, hookTimeout: 30_000, pool: "forks" },
});
