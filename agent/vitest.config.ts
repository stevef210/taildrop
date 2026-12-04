/** Tests for Undertow (agent/). Run: npx vitest run --config agent/vitest.config.ts */
import { defineConfig } from "vitest/config";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export default defineConfig({
  // same alias as the root config: the DLMM SDK's ESM build has a directory import Node rejects
  resolve: { alias: { "@meteora-ag/dlmm": require.resolve("@meteora-ag/dlmm") } },
  test: { root: ".", include: ["agent/**/*.test.ts"], testTimeout: 120_000 },
});
