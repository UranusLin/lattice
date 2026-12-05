import { describe, expect, it } from "vitest";
import {
  chainName,
  describePayment,
  explorerAddress,
  registrationFacts,
  registryLink,
} from "./ens-display";

describe("payment preferences", () => {
  it("native HBAR and USDC on Hedera testnet", () => {
    expect(describePayment({ chainId: 296 }).label).toBe("HBAR on Hedera testnet");
    expect(
      describePayment({ chainId: 296, token: "0x0000000000000000000000000000000000001549" }),
    ).toMatchObject({
      label: "USDC on Hedera testnet",
      asset: "USDC",
      known: true,
    });
  });
  it("unknown chains and tokens stay visible", () => {
    expect(describePayment({ chainId: 777 }).label).toBe("native coin on chain 777");
    const t = describePayment({
      chainId: 296,
      token: "0x00000000000000000000000000000000000000ff",
    });
    expect(t).toMatchObject({
      label: "token on Hedera testnet",
      asset: "0x00000000000000000000000000000000000000ff",
      known: false,
    });
  });
});

describe("links", () => {
  it("chain names and explorers", () => {
    expect(chainName(296n)).toBe("Hedera testnet");
    expect(explorerAddress(296, "0xabc")).toBe("https://hashscan.io/testnet/account/0xabc");
    expect(explorerAddress(11155111, "0xabc")).toBe("https://sepolia.etherscan.io/address/0xabc");
    expect(registryLink(296n, "0x8004")).toBe("https://hashscan.io/testnet/contract/0x8004");
    expect(registryLink(296n, undefined)).toBeNull();
  });
});

describe("ENSIP-25 in both directions", () => {
  it("green only when the name claims it and the registry file names the name", () => {
    expect(registrationFacts(true, { registry: "ok" }).verdict).toBe("verified");
  });
  it("a record on the name alone is only a claim", () => {
    const f = registrationFacts(true, { registry: "file-does-not-name-this-ens" });
    expect(f.verdict).toBe("claimed-by-name");
    expect(f.verdictText).toMatch(/claimed by the name only: .*does not name this ENS name/);
    expect(
      registrationFacts(true, { registry: "file-unreachable", detail: "HTTP 404" }).registryToName
        ?.text,
    ).toMatch(/HTTP 404/);
  });
  it("still checking, and not set", () => {
    expect(registrationFacts(true, null).verdict).toBe("checking");
    expect(registrationFacts(false, { registry: "ok" }).verdict).toBe("not-set");
  });
});
