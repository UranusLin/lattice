import { keccak256 } from "viem";
import { describe, expect, it } from "vitest";
import { generateKey, toBase64 } from "../pq";
import { ensConfigSchema, parseAgentPublic } from "./config";
import { HEDERA_REGISTRY_7930, agentUri, renderRegistrationFile } from "./erc8004";
import example from "../../../ens.config.example.json";

describe("ens config", () => {
  it("the example config parses", () => {
    const cfg = ensConfigSchema.parse(example);
    expect(cfg.paymentTokens).toEqual(["0x0000000000000000000000000000000000001549"]);
    expect(agentUri(cfg)).toBe("https://lattice.example/agent.json");
    expect(agentUri({ siteUrl: "https://x.example///" })).toBe("https://x.example/agent.json");
  });

  it("validates agent-public.json", () => {
    const { publicKey } = generateKey("ML-DSA-65");
    const good = {
      alg: "ML-DSA-65",
      publicKey: toBase64(publicKey),
      address: "0x2222222222222222222222222222222222222222",
    };
    expect(parseAgentPublic(good).publicKey).toEqual(publicKey);
    expect(() => parseAgentPublic({ ...good, alg: "ML-DSA-44" })).toThrow();
    expect(() => parseAgentPublic({ ...good, publicKey: toBase64(publicKey.slice(1)) })).toThrow(
      /1952/,
    );
    expect(() => parseAgentPublic({ ...good, address: "0x12" })).toThrow();
    const { address: _a, ...noAddr } = good;
    void _a;
    expect(parseAgentPublic({ ...noAddr, agentAddress: good.address }).address).toBe(good.address);
    expect(() => parseAgentPublic(noAddr)).toThrow();
    expect(() => parseAgentPublic({ ...good, publicKeyKeccak256: `0x${"00".repeat(32)}` })).toThrow(
      /Keccak256 does not match/,
    );
    expect(parseAgentPublic({ ...good, publicKeyKeccak256: keccak256(publicKey) }).alg).toBe(
      "ML-DSA-65",
    );
  });
});

describe("ERC-8004 registration file", () => {
  it("ERC-7930 of the Hedera testnet registry", () => {
    expect(HEDERA_REGISTRY_7930).toBe("0x00010000020128148004a818bfb912233c491871b3d84c89a494bd9e");
  });

  it("renders the spec shape with the ENS service and the registration once the id is known", () => {
    const cfg = ensConfigSchema.parse(example);
    const before = renderRegistrationFile(cfg);
    expect(before.type).toBe("https://eips.ethereum.org/EIPS/eip-8004#registration-v1");
    expect(before.services).toContainEqual({
      name: "ENS",
      endpoint: "treasurer.latticefleet.eth",
      version: "v1",
    });
    expect(before.services).toContainEqual({ name: "web", endpoint: "https://lattice.example" });
    expect(before.registrations).toEqual([]);
    const after = renderRegistrationFile({ ...cfg, erc8004: { ...cfg.erc8004, agentId: "317" } });
    expect(after.registrations).toEqual([
      { agentId: 317, agentRegistry: "eip155:296:0x8004A818BFB912233c491871b3d84c89A494BD9e" },
    ]);
  });
});
