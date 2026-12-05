import {
  CallExecutionError,
  ContractFunctionExecutionError,
  HttpRequestError,
  RpcRequestError,
} from "viem";
import { describe, expect, it } from "vitest";
import { vaultAbi } from "../lib/chain/abis";
import { safeError, scrub } from "./errors";

const URL_WITH_KEY = "https://rpc.secret-provider.example/v1/api?key=secret";

function leaks(s: string): boolean {
  return /secret|secret-provider|example\/v1|key=/.test(s);
}

describe("safeError", () => {
  it("does not leak the URL, host or key of a viem HTTP error", () => {
    const e = new HttpRequestError({
      url: URL_WITH_KEY,
      status: 500,
      body: { method: "eth_call", params: ["0xdeadbeef"] },
      details: "Internal Server Error",
    });
    expect(e.message).toContain("secret"); // the raw message does leak
    const s = safeError(e);
    expect(leaks(s)).toBe(false);
    expect(s).toBe("HTTP request failed.");
  });

  it("does not leak through a nested contract-call error", () => {
    const rpc = new RpcRequestError({
      body: { method: "eth_call" },
      error: { code: 3, message: `execution reverted, see ${URL_WITH_KEY}` },
      url: URL_WITH_KEY,
    });
    const call = new CallExecutionError(rpc, { to: "0x0000000000000000000000000000000000000001" });
    const e = new ContractFunctionExecutionError(call, {
      abi: vaultAbi,
      functionName: "usedToday",
      contractAddress: "0x0000000000000000000000000000000000000001",
    });
    expect(e.message).toContain("secret");
    const s = safeError(e);
    expect(leaks(s)).toBe(false);
    expect(s.length).toBeLessThanOrEqual(200);
  });

  it("scrubs plain errors with URLs, bare hosts and detail lines", () => {
    const e = new Error(
      `fetch failed for ${URL_WITH_KEY}\n\nURL: ${URL_WITH_KEY}\nRequest body: {"x":1}\ngetaddrinfo ENOTFOUND rpc.secret-provider.example:443`,
    );
    const s = safeError(e);
    expect(leaks(s)).toBe(false);
    expect(s).toBe("fetch failed for [url] getaddrinfo ENOTFOUND [host]");
  });

  it("caps the length and handles non-errors", () => {
    expect(safeError(new Error("x".repeat(500))).length).toBe(200);
    expect(safeError("plain")).toBe("plain");
    expect(safeError(undefined)).toBe("undefined");
    expect(safeError(new Error(""))).toBe("error");
  });

  it("keeps hex, numbers and error names intact", () => {
    expect(scrub("OverDailyLimit(500, 400) at 0xabc123")).toBe(
      "OverDailyLimit(500, 400) at 0xabc123",
    );
  });
});
