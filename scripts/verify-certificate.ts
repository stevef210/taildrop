/**
 * Verify a TailDrop Exit Certificate offline (no network, no API key).
 *
 *   npx tsx scripts/verify-certificate.ts exit-certificate-XXXX.json
 *
 * Rebuilds the bin market from the snapshot in the file, then re-derives the worst-case depth
 * curve, the Exit Quorum and the witness coalition with src/verify/independent.ts (its own dual
 * and brute force, no engine code), and checks the recorded Meteora SDK quotes. Exit code 1 on
 * any failed check.
 */
import fs from "node:fs";
import { verifyCertificate } from "../src/verify/certificate.js";

const file = process.argv[2];
if (!file) { console.error("usage: npx tsx scripts/verify-certificate.ts <certificate.json>"); process.exit(2); }
const cert = JSON.parse(fs.readFileSync(file, "utf8"));
console.log(`${cert.pool.name ?? ""} ${cert.pool.address}`);
console.log(cert.claim.statement);
console.log(`snapshot ${cert.snapshotRead.fetchedAt}, slot ${cert.snapshotRead.slots.pair}\n`);
const t0 = Date.now();
const { ok, checks } = verifyCertificate(cert);
for (const c of checks) console.log(`${c.pass === null ? "SKIP" : c.pass ? "PASS" : "FAIL"}  ${c.name}\n      ${c.detail}`);
console.log(`\n${ok ? "VERIFIED" : "NOT VERIFIED"} (${checks.filter((c) => c.pass).length} passed, ${checks.filter((c) => c.pass === false).length} failed, ${checks.filter((c) => c.pass === null).length} skipped) in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
console.log("Not checked here: on-chain execution (no transaction was sent), and whether the reference price is fair.");
process.exit(ok ? 0 : 1);
