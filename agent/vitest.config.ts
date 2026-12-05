/** Tests for Undertow (agent/). Run: npx vitest run --config agent/vitest.config.ts */
import { configDefaults, defineConfig } from "vitest/config";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export default defineConfig({
  // same alias as the root config: the DLMM SDK's ESM build has a directory import Node rejects
  resolve: { alias: { "@meteora-ag/dlmm": require.resolve("@meteora-ag/dlmm") } },
  // agent/data holds stores and, while `acceptance.ts --run-tests` runs, older commits' sources extracted to test them:
  // never collect tests from there
  test: { root: ".", include: ["agent/**/*.test.ts"], exclude: [...configDefaults.exclude, "agent/data/**"], testTimeout: 120_000 },
});
