import { describe, expect, it } from "vitest";
import { chainName, describePayment, explorerAddress, registryLink } from "./ens-display";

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
