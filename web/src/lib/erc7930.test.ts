import { describe, expect, it } from "vitest";
import { decodeEvm, encodeEvm, splitConcatenated } from "./erc7930";

const MAINNET_REG = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432";
const TESTNET_REG = "0x8004A818BFB912233c491871b3d84c89A494BD9e";
const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const BASE_USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const ENSIP31_LIST =
  "0x00010000010114a0b86991c6218b36c1d19d4a2e9eb0ce3606eb480001000002210514833589fcd6edb6e08f4c7c32d4f71b54bda0291300010000010100";

describe("encodeEvm", () => {
  it("matches spec vectors", () => {
    expect(encodeEvm(1, MAINNET_REG)).toBe(
      "0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432",
    );
    expect(encodeEvm(11155111, TESTNET_REG)).toBe(
      "0x0001000003aa36a7148004a818bfb912233c491871b3d84c89a494bd9e",
    );
    expect(encodeEvm(296, TESTNET_REG)).toBe(
      "0x00010000020128148004a818bfb912233c491871b3d84c89a494bd9e",
    );
    expect(encodeEvm(1)).toBe("0x00010000010100");
    expect(encodeEvm(BigInt(8453), BASE_USDC)).toBe(
      "0x0001000002210514833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    );
  });

  it("rejects bad input", () => {
    expect(() => encodeEvm(0)).toThrow();
    expect(() => encodeEvm(-1)).toThrow();
    expect(() => encodeEvm(1.5)).toThrow();
    expect(() => encodeEvm(1, "0x1234")).toThrow();
  });
});

describe("decodeEvm", () => {
  it("round-trips", () => {
    for (const [id, a] of [
      [1, MAINNET_REG],
      [296, TESTNET_REG],
      [11155111, undefined],
      [255, USDC],
      [256, USDC],
    ] as const) {
      const d = decodeEvm(encodeEvm(id, a));
      expect(d.chainId).toBe(BigInt(id));
      expect(d.address).toBe(a?.toLowerCase());
    }
    expect(decodeEvm("0x00010000010100")).toEqual({ chainId: BigInt(1) });
  });

  it("rejects malformed", () => {
    for (const bad of [
      "",
      "0x",
      "0x0001",
      "0x00020000010100", // version 2
      "0x00010001010100", // chain type not eip155
      "0x000100000000", // no chain ref
      "0x0001000002000100", // non-minimal chain ref
      "0x0001000001010a" + "00".repeat(10), // address length 10
      "0x00010000010114" + "00".repeat(19), // truncated address
      "0x0001000001010000", // trailing byte
      "0x0001000001010", // odd length
      "0x000100000101zz",
    ]) {
      expect(() => decodeEvm(bad), bad).toThrow();
    }
  });
});

describe("splitConcatenated", () => {
  it("splits the ENSIP-31 spec example", () => {
    expect(splitConcatenated(ENSIP31_LIST)).toEqual([
      { chainId: BigInt(1), address: USDC },
      { chainId: BigInt(8453), address: BASE_USDC },
      { chainId: BigInt(1) },
    ]);
    expect(splitConcatenated("0x")).toEqual([]);
  });

  it("throws on any malformed entry", () => {
    expect(() => splitConcatenated(ENSIP31_LIST + "00")).toThrow();
    expect(() => splitConcatenated(ENSIP31_LIST.slice(0, -2))).toThrow();
    expect(() =>
      splitConcatenated(ENSIP31_LIST.replace("00010000022105", "00010001022105")),
    ).toThrow();
  });
});
