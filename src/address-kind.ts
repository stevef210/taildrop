/**
 * What an address is, when it is not a Meteora DLMM pool: the pool page answers "that's a token, here are its
 * pools" or "not a Meteora DLMM pool" instead of a decoder error ("Invalid account discriminator").
 */
import { HttpError } from "./errors.js";

export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCAz7AXbiH";
export const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const MINT_LEN = 82;
const ACCOUNT_LEN = 165;

export type AddressKind = "missing" | "mint" | "token-account" | "wallet" | "dlmm" | "other";

/** classify an account from its owner program and data (null = no account at the address) */
export function addressKind(info: { owner: string; data: Uint8Array } | null, dlmmProgram: string): AddressKind {
  if (!info) return "missing";
  if (info.owner === dlmmProgram) return "dlmm";
  if (info.owner === SYSTEM_PROGRAM) return "wallet";
  if (info.owner === TOKEN_PROGRAM) return info.data.length === MINT_LEN ? "mint" : info.data.length === ACCOUNT_LEN ? "token-account" : "other";
  if (info.owner === TOKEN_2022_PROGRAM) {
    if (info.data.length === MINT_LEN) return "mint";
    if (info.data.length === ACCOUNT_LEN) return "token-account";
    // extended accounts: the account-type byte after the base account layout (1 = mint, 2 = token account)
    if (info.data.length > ACCOUNT_LEN) return info.data[ACCOUNT_LEN] === 1 ? "mint" : info.data[ACCOUNT_LEN] === 2 ? "token-account" : "other";
    return "other";
  }
  return "other";
}

/** the answer for an address that is not a DLMM pool; null when it is one (the original error stands) */
export function notAPoolError(address: string, kind: AddressKind, owner: string | null): HttpError | null {
  switch (kind) {
    case "dlmm": return null;
    case "mint": return new HttpError(422, "token_mint", "That's a token address, not a pool. Pick one of its Meteora DLMM pools.", { mint: address });
    case "missing": return new HttpError(404, "not_found", "There is no account at this address on Solana mainnet. Check that it was copied whole.");
    case "wallet": return new HttpError(422, "not_dlmm_pool", "That's a wallet address, not a pool. Paste a Meteora DLMM pool address, or a token address to see its pools.", { owner });
    case "token-account": return new HttpError(422, "not_dlmm_pool", "That's a token account (a wallet's balance of a token), not a pool. Paste a Meteora DLMM pool address, or the token's address to see its pools.", { owner });
    default: return new HttpError(422, "not_dlmm_pool", "That address isn't a Meteora DLMM pool. TailDrop reads Meteora DLMM pools only.", { owner });
  }
}
