/** Re-pin agent/sim/golden/fills.json under the current SIM_VERSION. Only after checking no fill amount moved, or after bumping SIM_VERSION. */
import fs from "node:fs";
import { SIM_VERSION } from "./version.js";
import { PIN_FILE, pinCases, pinsOf, runPin } from "./pins.js";
const cases = pinCases().map((c) => ({ ...c, hashes: pinsOf(runPin(c)) }));
fs.writeFileSync(PIN_FILE, JSON.stringify({ simVersion: SIM_VERSION, note: "sha256 of canonical toJSONSafe(fill) per branch slice; see agent/sim/version.ts", cases }, null, 1) + "\n");
console.log(`pinned ${cases.length} cases under ${SIM_VERSION}`);
