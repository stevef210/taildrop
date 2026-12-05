import { describe, expect, it } from "vitest";
import { addressKind, notAPoolError, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, SYSTEM_PROGRAM } from "../src/address-kind.js";

const DLMM = "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo";
const acct = (owner: string, len: number, typeByte?: number) => {
  const data = new Uint8Array(len);
  if (typeByte !== undefined) data[165] = typeByte;
  return { owner, data };
};

describe("addressKind", () => {
  it("tells pools, mints, token accounts, wallets and missing accounts apart", () => {
    expect(addressKind(null, DLMM)).toBe("missing");
    expect(addressKind(acct(DLMM, 904), DLMM)).toBe("dlmm");
    expect(addressKind(acct(SYSTEM_PROGRAM, 0), DLMM)).toBe("wallet");
    expect(addressKind(acct(TOKEN_PROGRAM, 82), DLMM)).toBe("mint");
    expect(addressKind(acct(TOKEN_PROGRAM, 165), DLMM)).toBe("token-account");
    expect(addressKind(acct(TOKEN_2022_PROGRAM, 82), DLMM)).toBe("mint");
    expect(addressKind(acct(TOKEN_2022_PROGRAM, 300, 1), DLMM)).toBe("mint");
    expect(addressKind(acct(TOKEN_2022_PROGRAM, 300, 2), DLMM)).toBe("token-account");
    expect(addressKind(acct("Other1111111111111111111111111111111111111", 10), DLMM)).toBe("other");
  });
});

describe("notAPoolError", () => {
  it("answers a mint with its address and a pool with nothing", () => {
    const e = notAPoolError("Mint1", "mint", TOKEN_PROGRAM)!;
    expect(e.status).toBe(422);
    expect(e.body()).toMatchObject({ code: "token_mint", mint: "Mint1" });
    expect(notAPoolError("Pool1", "dlmm", DLMM)).toBeNull();
    expect(notAPoolError("X", "missing", null)!.status).toBe(404);
    expect(notAPoolError("X", "other", "Prog")!.body()).toMatchObject({ code: "not_dlmm_pool" });
    expect(notAPoolError("X", "other", "Prog")!.message).not.toMatch(/discriminator/);
  });
});
