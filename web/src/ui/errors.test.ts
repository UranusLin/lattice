import { describe, expect, it } from "vitest";
import {
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  encodeErrorResult,
} from "viem";
import { vaultAbi } from "../lib/chain/vault-abi";
import { decodeRevertData, describeError, vaultErrorMessage } from "./errors";

describe("vaultErrorMessage", () => {
  it("speaks in HBAR, not tinybars", () => {
    expect(vaultErrorMessage("OverTradeLimit", [600000000n, 500000000n])).toBe(
      "This trade is worth 6 HBAR; the agent may move at most 5 HBAR per trade.",
    );
    expect(vaultErrorMessage("OverDailyLimit", [2100000000n, 2000000000n])).toMatch(
      /21 HBAR.*20 HBAR/,
    );
  });
  it("covers every error the vault declares", () => {
    const names = vaultAbi.filter((x) => x.type === "error").map((x) => x.name);
    expect(names.length).toBeGreaterThan(10);
    for (const n of names)
      expect(vaultErrorMessage(n, [1n, 2n])).not.toMatch(/refused the call \(/);
  });
  it("keeps unknown names", () => {
    expect(vaultErrorMessage("Mystery")).toBe("The vault refused the call (Mystery).");
  });
  it("formats cooldown time in UTC", () => {
    expect(vaultErrorMessage("Cooldown", [1796447337n])).toMatch(/05 Dec 05:08:57 UTC/);
  });
});

describe("decodeRevertData", () => {
  it("decodes vault revert data", () => {
    const data = encodeErrorResult({ abi: vaultAbi, errorName: "ProposalNotPending", args: [3n] });
    expect(decodeRevertData(data)).toMatch(/Proposal 3 is no longer pending/);
  });
  it("returns null for junk", () => {
    expect(decodeRevertData("0x")).toBeNull();
    expect(decodeRevertData("0xdeadbeef")).toBeNull();
    expect(decodeRevertData(undefined)).toBeNull();
  });
});

describe("describeError", () => {
  it("wallet rejection", () => {
    expect(describeError({ code: 4001, message: "User rejected the request." })).toBe(
      "You cancelled the request in your wallet.",
    );
    expect(describeError({ message: "outer", cause: { code: 4001 } })).toBe(
      "You cancelled the request in your wallet.",
    );
  });
  it("contract revert through viem", () => {
    const data = encodeErrorResult({ abi: vaultAbi, errorName: "BadPqSignature" });
    const reverted = new ContractFunctionRevertedError({
      abi: vaultAbi,
      data,
      functionName: "approve",
    });
    const err = new ContractFunctionExecutionError(reverted, {
      abi: vaultAbi,
      functionName: "approve",
      args: [1n, "0x"],
    });
    expect(describeError(err)).toMatch(/rejected the post-quantum signature/);
  });
  it("plain errors", () => {
    expect(describeError(new Error("network down\nstack"))).toBe("network down");
    expect(describeError("x")).toBe("x");
  });
});
