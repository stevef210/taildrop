/** CJS/ESM interop shim: the SDK ships CommonJS with `exports.default = DLMM`. */
import * as pkg from "@meteora-ag/dlmm";
type DLMMClass = typeof pkg.default.default;
const mod: any = pkg;
export const DLMM: DLMMClass = (typeof mod.default === "function" ? mod.default : mod.default?.default) as DLMMClass;
export type DLMM = InstanceType<DLMMClass>;
