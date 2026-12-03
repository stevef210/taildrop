/** Captured live pools (tests/fixtures, from scripts/capture-fixture.ts), decoded for offline use. */
import fs from "node:fs";
import path from "node:path";
import { decodeSnapshot } from "../src/fixture.js";

export { decode } from "../src/fixture.js";

const dir = path.resolve(__dirname, "fixtures");
export const fixtures = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => {
  const j = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
  const snap = decodeSnapshot(j);
  return { ...j, snap } as any;
});
