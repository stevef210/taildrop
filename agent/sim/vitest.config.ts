/** Tests for the Undertow simulator: npx vitest run --config agent/sim/vitest.config.ts */
import { defineConfig } from "vitest/config";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export default defineConfig({
  root,
  // the DLMM SDK's ESM build has a directory import Node's ESM loader rejects: use its CommonJS build
  resolve: { alias: { "@meteora-ag/dlmm": require.resolve("@meteora-ag/dlmm") } },
  test: { include: ["agent/sim/**/*.test.ts"], testTimeout: 120_000 },
});
