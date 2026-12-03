import { defineConfig } from "vitest/config";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export default defineConfig({
  resolve: {
    // The DLMM SDK's ESM build has a directory import Node's ESM loader rejects;
    // use its CommonJS build, as tsx does at runtime.
    alias: { "@meteora-ag/dlmm": require.resolve("@meteora-ag/dlmm") },
  },
  test: { include: ["tests/**/*.test.ts"], testTimeout: 60_000 },
});
