// Types for serve.mjs (plain JS so `node agent/ui/serve.mjs` needs no build step).
import type { Server } from "node:http";

export function resolveStatic(root: string, pathname: string): string | null;
export function localHost(host: string | undefined): boolean;
export function createUiServer(opts: { dbFile: string; killFile?: string | null; verifyFile?: string | null; root?: string }): Server;
