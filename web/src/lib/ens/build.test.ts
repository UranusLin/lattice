import { decodeFunctionData, keccak256, namehash, stringToHex, toFunctionSelector } from "viem";
import { describe, expect, it } from "vitest";
import { encodeEvm } from "../erc7930";
import { accountProofKey, encodeAccountProof, evmCoinType } from "../ensip";
import { generateKey } from "../pq";
import {
  AGENT_REGISTRY_HINT_RECORD,
  AGENT_VAULT_RECORD,
  DELEGATED_TEXT_KEYS,
  formatCaip10,
  parseCaip10,
  agentRecords,
  agentResolverVersion,
  ethLabel,
  formatRegistryHint,
  keyResource,
  ownedResolverSalt,
  parseRegistryHint,
  predictProxyAddress,
  recordLabel,
  resolverInitData,
  setRecordCall,
  setterFor,
  splitByGas,
  splitName,
  userRegistrySalt,
} from "./build";
import {
  ALL_ROLES,
  ENS_SEPOLIA,
  REGISTRANT_ROLE_BITMAP,
  RESOLVER_ROLES,
  permissionedResolverAbi,
  resolverProfileAbi,
} from "./contracts";

const OWNER = "0x1111111111111111111111111111111111111111";
const AGENT = "0x2222222222222222222222222222222222222222";

describe("proxy salts and addresses", () => {
  it("ownedResolverSalt follows keccak256(abi.encode(keccak256('OwnedResolver'), owner, version))", () => {
    const a = ownedResolverSalt(OWNER, BigInt(0));
    const b = ownedResolverSalt(OWNER, BigInt(1));
    expect(a).not.toBe(b);
    // abi.encode of (bytes32, address, uint256) is three 32-byte words
    const manual = keccak256(
      `0x${keccak256(stringToHex("OwnedResolver")).slice(2)}${OWNER.slice(2).padStart(64, "0")}${"0".repeat(64)}`,
    );
    expect(a).toBe(BigInt(manual));
  });

  it("userRegistrySalt uses the namehash of the normalized name", () => {
    expect(userRegistrySalt("LatticeFleet.eth", BigInt(0))).toBe(
      userRegistrySalt("latticefleet.eth", BigInt(0)),
    );
    const manual = keccak256(
      `0x${keccak256(stringToHex("UserRegistry")).slice(2)}${namehash("latticefleet.eth").slice(2)}${"0".repeat(64)}`,
    );
    expect(userRegistrySalt("latticefleet.eth", BigInt(0))).toBe(BigInt(manual));
  });

  it("agent resolver versions are distinct per agent name", () => {
    expect(agentResolverVersion("a.fleet.eth")).not.toBe(agentResolverVersion("b.fleet.eth"));
    expect(agentResolverVersion("a.fleet.eth")).toBe(BigInt(namehash("a.fleet.eth")));
  });

  it("predictProxyAddress matches the Sepolia VerifiableFactory (vector read with eth_call on 2026-12-05)", () => {
    // predictProxyAddress(0x1111…1111, 12345) on 0xda70…2991, proxyLogic() = 0xC41576B4B809B99CF0fF2e5B41b4F147cd9b6BDd
    expect(
      predictProxyAddress({
        factory: ENS_SEPOLIA.verifiableFactory,
        proxyLogic: "0xC41576B4B809B99CF0fF2e5B41b4F147cd9b6BDd",
        deployer: OWNER,
        salt: BigInt(12345),
      }),
    ).toBe("0x0710C82C990Ae6CE402FE6CDBcD26aef9e77aB74");
  });

  it("resolverInitData grants ALL_ROLES to the owner", () => {
    const d = decodeFunctionData({ abi: permissionedResolverAbi, data: resolverInitData(OWNER) });
    expect(d.functionName).toBe("initialize");
    expect(d.args).toEqual([[{ account: OWNER, roleBitmap: ALL_ROLES }], []]);
  });
});

describe("roles and setters", () => {
  it("role constants match the Solidity libraries", () => {
    expect(ALL_ROLES).toBe(BigInt(`0x${"1".repeat(64)}`));
    expect(RESOLVER_ROLES.SET_TEXT).toBe(BigInt(16));
    expect(RESOLVER_ROLES.SET_DATA).toBe(BigInt(16777216));
    // SET_SUBREGISTRY(+admin) | SET_RESOLVER(+admin) | CAN_TRANSFER_ADMIN
    const expected =
      (BigInt(1) << BigInt(20)) |
      (BigInt(1) << BigInt(148)) |
      (BigInt(1) << BigInt(24)) |
      (BigInt(1) << BigInt(152)) |
      (BigInt(1) << BigInt(156));
    expect(REGISTRANT_ROLE_BITMAP).toBe(expected);
  });

  it("keyResource equals the resource the live resolver derives (decodeSetter / revert args on Sepolia)", () => {
    expect(keyResource("agent-context")).toBe(
      BigInt("9756880871211087119462890628410095969001155726731944382148495028902581750468"),
    );
    expect(keyResource("pq-key[ml-dsa-65]")).toBe(
      BigInt("12625255828708164420614220184741581150275709244122633895739934580349417200997"),
    );
    expect(keyResource("payment-preference")).toBe(
      BigInt("717836217728858978249191147407975971939486451155307629922067954320723726527"),
    );
  });

  it("setterFor encodes the setter with empty name and value", () => {
    const t = decodeFunctionData({
      abi: permissionedResolverAbi,
      data: setterFor({ kind: "text", key: "agent-context" }),
    });
    expect(t.functionName).toBe("setText");
    expect(t.args).toEqual(["0x", "agent-context", ""]);
    const d = decodeFunctionData({
      abi: permissionedResolverAbi,
      data: setterFor({ kind: "data", key: "pq-key[ml-dsa-65]" }),
    });
    expect(d.functionName).toBe("setData");
    const a = decodeFunctionData({
      abi: permissionedResolverAbi,
      data: setterFor({ kind: "addr", coinType: BigInt(60) }),
    });
    expect(a.args).toEqual(["0x", BigInt(60), "0x"]);
  });

  it("the data getter selector is the ENSIP-24 interface id", () => {
    expect(toFunctionSelector(resolverProfileAbi[2])).toBe("0xecbfada3");
  });
});

describe("names and hints", () => {
  it("splits and validates labels", () => {
    expect(splitName("Treasurer.LatticeFleet.eth")).toEqual({
      name: "treasurer.latticefleet.eth",
      label: "treasurer",
      parent: "latticefleet.eth",
    });
    expect(ethLabel("latticefleet.eth")).toBe("latticefleet");
    expect(() => ethLabel("a.b")).toThrow();
    expect(() => splitName("eth")).toThrow();
  });

  it("round-trips the agent-registry hint", () => {
    const reg = encodeEvm(296, "0x8004A818BFB912233c491871b3d84c89A494BD9e");
    const h = formatRegistryHint(reg, BigInt(317));
    expect(h).toBe("0x00010000020128148004a818bfb912233c491871b3d84c89a494bd9e:317");
    expect(parseRegistryHint(h)).toEqual({ registry7930: reg, agentId: "317" });
    expect(parseRegistryHint("0x1234:1")).toBeNull();
    expect(parseRegistryHint("nonsense")).toBeNull();
    expect(() => formatRegistryHint(reg, "x1")).toThrow();
  });
});

describe("agentRecords", () => {
  const pq = generateKey("ML-DSA-65");
  const base = {
    agentAddress: AGENT as `0x${string}`,
    context: "ctx",
    webEndpoint: "https://lattice.example/",
    log: { network: "testnet" as const, topicId: "0.0.42" },
    payment: [
      { chainId: 296 },
      { chainId: 296, token: "0x0000000000000000000000000000000000001549" as const },
    ],
    pqKey: { alg: "ML-DSA-65" as const, publicKey: pq.publicKey },
  };

  it("writes the minimal set without optional records", () => {
    const labels = agentRecords(base).map(recordLabel);
    expect(labels).toEqual([
      "addr 60",
      `addr ${evmCoinType(296)}`,
      "text agent-context",
      "text agent-endpoint[web]",
      "text agent-log",
      "data accounts[296]",
      "data accounts-chains",
      "data payment-preference",
      "data pq-key[ml-dsa-65]",
    ]);
  });

  it("adds mcp, ENSIP-25 and the ENSIP-28 proof when given", () => {
    const reg = encodeEvm(296, "0x8004A818BFB912233c491871b3d84c89A494BD9e");
    const recs = agentRecords({
      ...base,
      mcpEndpoint: "https://mcp.lattice.example/",
      registration: { registry7930: reg, agentId: "7" },
      consent: { expiresAt: BigInt(2000000000), signature: "0x1234" },
    });
    const byLabel = new Map(recs.map((r) => [recordLabel(r), r]));
    expect(byLabel.get("text agent-endpoint[mcp]")?.kind).toBe("text");
    expect(byLabel.get(`text ${AGENT_REGISTRY_HINT_RECORD}`)).toMatchObject({ value: `${reg}:7` });
    expect(byLabel.get(`text agent-registration[${reg}][7]`)).toMatchObject({ value: "1" });
    expect(byLabel.get(`data ${accountProofKey(296, AGENT)}`)).toMatchObject({
      value: encodeAccountProof(BigInt(2000000000), "0x1234"),
    });
    const pqRec = byLabel.get("data pq-key[ml-dsa-65]");
    expect(pqRec?.kind === "data" && (pqRec.value.length - 2) / 2).toBe(1952);
  });

  it("setRecordCall DNS-encodes the name", () => {
    const d = decodeFunctionData({
      abi: permissionedResolverAbi,
      data: setRecordCall("a.b.eth", { kind: "text", key: "k", value: "v" }),
    });
    expect(d.args).toEqual(["0x0161016203657468" + "00", "k", "v"]);
  });
});

describe("splitByGas", () => {
  it("groups under the limit and isolates oversized calls", () => {
    const gas = [3, 3, 3, 10, 1].map(BigInt);
    expect(splitByGas(gas.length, (i) => gas[i], BigInt(7))).toEqual([[0, 1], [2], [3], [4]]);
    expect(splitByGas(0, () => BigInt(0), BigInt(1))).toEqual([]);
  });
});

describe("agent-vault (CAIP-10)", () => {
  const V = "0x8004A818BFB912233c491871b3d84c89A494BD9e";
  it("formats checksummed and round-trips", () => {
    expect(AGENT_VAULT_RECORD).toBe("agent-vault");
    const s = formatCaip10(296, V.toLowerCase());
    expect(s).toBe(`eip155:296:${V}`);
    expect(parseCaip10(s)).toEqual({ chainId: 296, address: V });
    expect(parseCaip10(`eip155:296:${V.toLowerCase()}`)).toEqual({ chainId: 296, address: V });
    expect(parseCaip10(`eip155:296:0x${V.slice(2).toUpperCase()}`)).toEqual({
      chainId: 296,
      address: V,
    });
  });

  it("rejects anything not strictly eip155:<id>:<address>", () => {
    for (const bad of [
      "",
      `eip155:0296:${V}`,
      `eip155:0:${V}`,
      `eip155:-1:${V}`,
      `eip155:296:${V} `,
      ` eip155:296:${V}`,
      `EIP155:296:${V}`,
      `solana:296:${V}`,
      `eip155:296:${V.slice(0, -1)}`,
      `eip155:296:${V}00`,
      `eip155:296:0x8004a818BFB912233c491871b3d84c89A494BD9e`, // bad checksum
      `eip155::${V}`,
      `eip155:296`,
      `eip155:99999999999999999999:${V}`,
      V,
    ]) {
      expect(parseCaip10(bad), bad).toBeNull();
    }
    expect(() => formatCaip10(0, V)).toThrow();
    expect(() => formatCaip10(296, "0x12")).toThrow();
  });

  it("agentRecords writes agent-vault after agent-log when a vault is given", () => {
    const pq = generateKey("ML-DSA-65");
    const recs = agentRecords({
      agentAddress: AGENT,
      context: "c",
      webEndpoint: "https://x.example",
      log: { network: "testnet", topicId: "0.0.1" },
      vault: V,
      payment: [{ chainId: 296 }],
      pqKey: { alg: "ML-DSA-65", publicKey: pq.publicKey },
    });
    const labels = recs.map(recordLabel);
    expect(labels.indexOf("text agent-vault")).toBe(labels.indexOf("text agent-log") + 1);
    expect(recs.find((r) => r.kind === "text" && r.key === "agent-vault")).toMatchObject({
      value: `eip155:296:${V}`,
    });
    expect(DELEGATED_TEXT_KEYS).toEqual(["agent-context", "agent-endpoint[web]"]);
  });
});
