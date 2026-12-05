import { createPublicClient, custom, encodeErrorResult, stringToHex, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { vaultAbi } from "../lib/chain/abis";
import { hederaTestnet } from "../lib/chain/hedera";
import { revertName } from "./act";

/** Public client whose eth_call fails the way Hashio does: JSON-RPC error code 3 with `data`. */
function revertingClient(data: Hex) {
  return createPublicClient({
    chain: hederaTestnet("http://unused"),
    transport: custom({
      async request({ method }) {
        if (method === "eth_call") {
          // Shape copied from a live Hashio testnet revert (2026-12-05).
          throw Object.assign(new Error("execution reverted: CONTRACT_REVERT_EXECUTED"), {
            code: 3,
            data,
          });
        }
        if (method === "eth_chainId") return "0x128";
        throw new Error(`unexpected ${method}`);
      },
    }),
  });
}

const VAULT = "0x00000000000000000000000000000000000000aa";
const trade = {
  tokenIn: VAULT,
  tokenOut: VAULT,
  fee: 3000,
  amountIn: 1n,
  minOut: 1n,
  deadline: 1n,
} as const;

async function simulateError(data: Hex): Promise<unknown> {
  try {
    await revertingClient(data).simulateContract({
      account: "0x00000000000000000000000000000000000000bb",
      address: VAULT,
      abi: vaultAbi,
      functionName: "rebalance",
      args: [trade, `0x${"11".repeat(32)}`],
    });
  } catch (e) {
    return e;
  }
  throw new Error("expected a revert");
}

describe("revertName", () => {
  it("decodes the vault's custom errors from a simulate revert", async () => {
    const data = encodeErrorResult({ abi: vaultAbi, errorName: "OverDailyLimit", args: [5n, 4n] });
    expect(revertName(await simulateError(data))).toBe("OverDailyLimit");
    const cooldown = encodeErrorResult({ abi: vaultAbi, errorName: "Cooldown", args: [123n] });
    expect(revertName(await simulateError(cooldown))).toBe("Cooldown");
    expect(
      revertName(
        await simulateError(encodeErrorResult({ abi: vaultAbi, errorName: "AgentExpired" })),
      ),
    ).toBe("AgentExpired");
  });

  it("decodes the per-token errors added with TokenConfig", async () => {
    const t = "0x0000000000000000000000000000000000001549";
    const cases = [
      encodeErrorResult({ abi: vaultAbi, errorName: "WrongFee", args: [3000, 1500] }),
      encodeErrorResult({ abi: vaultAbi, errorName: "OverTokenTradeLimit", args: [t, 2n, 1n] }),
      encodeErrorResult({ abi: vaultAbi, errorName: "OverTokenDailyLimit", args: [t, 2n, 1n] }),
    ];
    const names = [];
    for (const data of cases) names.push(revertName(await simulateError(data)));
    expect(names).toEqual(["WrongFee", "OverTokenTradeLimit", "OverTokenDailyLimit"]);
  });

  it("returns Hedera status reverts (ASCII revert data) as the status name", async () => {
    expect(revertName(await simulateError(stringToHex("INVALID_ACCOUNT_ID")))).toBe(
      "INVALID_ACCOUNT_ID",
    );
  });

  it("falls back to a short message", () => {
    expect(revertName(new Error("socket hang up"))).toBe("socket hang up");
  });
});
