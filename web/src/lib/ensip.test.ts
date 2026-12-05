import { describe, expect, it } from "vitest";
import {
  concat,
  decodeAbiParameters,
  domainSeparator,
  hashStruct,
  hashTypedData,
  keccak256,
  recoverTypedDataAddress,
  size,
  stringToBytes,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { namehash } from "viem/ens";
import { encodeEvm } from "./erc7930";
import {
  accountProofKey,
  accountsKey,
  agentEndpointKey,
  agentRegistrationKey,
  AGENT_LOG_RECORD,
  consentTypedData,
  CONSENT_TYPES,
  decodePaymentPreference,
  dnsEncodeName,
  encodeAccountProof,
  encodeAccounts,
  encodeAccountsChains,
  encodePaymentPreference,
  evmCoinType,
  formatLogPointer,
  parseLogPointer,
  PQ_KEY_RECORD,
} from "./ensip";

const ACCOUNT_A = "0xd8da6bf26964af9d7eed9e03e53415d37aa96045";
const ACCOUNT_B = "0xb8c2c29ee19d8307cb7255e1cd9cbde883a267d5";

describe("ENSIP-25", () => {
  it("matches the spec example", () => {
    const reg = encodeEvm(1, "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432");
    expect(agentRegistrationKey(reg, "167")).toBe(
      "agent-registration[0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432][167]",
    );
    expect(agentRegistrationKey(reg.toUpperCase().replace("0X", "0x"), BigInt(167))).toBe(
      agentRegistrationKey(reg, "167"),
    );
  });

  it("builds the Hedera testnet key", () => {
    const reg = encodeEvm(296, "0x8004A818BFB912233c491871b3d84c89A494BD9e");
    expect(agentRegistrationKey(reg, BigInt(7))).toBe(
      "agent-registration[0x00010000020128148004a818bfb912233c491871b3d84c89a494bd9e][7]",
    );
  });

  it("rejects bad ids and registries", () => {
    const reg = encodeEvm(1, "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432");
    expect(() => agentRegistrationKey(reg, "1]")).toThrow();
    expect(() => agentRegistrationKey(reg, "[1")).toThrow();
    expect(() => agentRegistrationKey(reg, "")).toThrow();
    expect(() => agentRegistrationKey(reg, BigInt(-1))).toThrow();
    expect(() => agentRegistrationKey("0x1234", "1")).toThrow();
  });
});

describe("ENSIP-26", () => {
  it("formats endpoint keys", () => {
    expect(agentEndpointKey("web")).toBe("agent-endpoint[web]");
    expect(agentEndpointKey("mcp")).toBe("agent-endpoint[mcp]");
    expect(() => agentEndpointKey("")).toThrow();
    expect(() => agentEndpointKey("a]b")).toThrow();
  });
});

describe("ENSIP-11", () => {
  it("computes EVM coin types", () => {
    expect(evmCoinType(296)).toBe(BigInt(2147483944));
    expect(evmCoinType(296)).toBe(BigInt(0x80000128));
    expect(evmCoinType(61)).toBe(BigInt(2147483709)); // spec example
    expect(evmCoinType(BigInt(11155111))).toBe(BigInt(0x80000000 + 11155111));
    expect(evmCoinType(0x7fffffff)).toBe(BigInt(0xffffffff));
    expect(() => evmCoinType(2 ** 31)).toThrow();
    expect(() => evmCoinType(-1)).toThrow();
  });
});

describe("ENSIP-28", () => {
  it("formats keys", () => {
    expect(accountsKey(296)).toBe("accounts[296]");
    expect(accountsKey(BigInt(1))).toBe("accounts[1]");
    expect(accountProofKey(296, "0xD8dA6BF26964aF9D7eEd9e03E53415D37aA96045")).toBe(
      `accounts[296][${ACCOUNT_A}]`,
    );
    expect(() => accountProofKey(296, "0x12")).toThrow();
  });

  it("encodes accounts as consecutive words, not a dynamic array", () => {
    const v = encodeAccounts([ACCOUNT_A, ACCOUNT_B]);
    expect(size(v)).toBe(64);
    expect(v).toBe(
      `0x${"0".repeat(24)}${ACCOUNT_A.slice(2)}${"0".repeat(24)}${ACCOUNT_B.slice(2)}`,
    );
    expect(encodeAccounts([])).toBe("0x");
    const c = encodeAccountsChains([1, 296]);
    expect(c).toBe(`0x${"1".padStart(64, "0")}${"128".padStart(64, "0")}`);
  });

  it("domain separator matches the spec vectors", () => {
    const domain = (chainId: number) =>
      consentTypedData({
        node: namehash("x.eth"),
        nameChainId: chainId,
        accountChainId: 1,
        account: ACCOUNT_A,
        expiresAt: 1,
      }).domain;
    expect(domainSeparator({ domain: domain(11155111) })).toBe(
      "0x0e8de794261382cbb6e04b05bebc36d7e32e3461ee7f992d81fb7236a1419cd6",
    );
    expect(domainSeparator({ domain: domain(1) })).toBe(
      "0xefbd5fd6831eeaf1b039217878898cb25c5afb12a1789321e1e4b870d56bdab0",
    );
    expect(
      keccak256(stringToBytes("EIP712Domain(string name,string version,uint256 chainId)")),
    ).toBe("0xc2f8787176b8ac6bf7215b4adcc1e069bf4ab82d9ab1df05a57a91d425935b6e");
  });

  it("Consent type hash matches the spec", () => {
    expect(
      keccak256(
        stringToBytes(
          "Consent(bytes32 node,uint256 accountChainId,address account,uint256 expiresAt)",
        ),
      ),
    ).toBe("0x8dff32c14409d396587044aa7663b77f60b1d374ec13710f3f0acdc3a810a94d");
    expect(CONSENT_TYPES.Consent.map((f) => `${f.type} ${f.name}`).join(",")).toBe(
      "bytes32 node,uint256 accountChainId,address account,uint256 expiresAt",
    );
  });

  it("typed data hashes as 0x1901 || domain || struct and round-trips a signature", async () => {
    const owner = privateKeyToAccount(`0x${"11".repeat(32)}`);
    const td = consentTypedData({
      node: namehash("alpha.lattice.eth"),
      nameChainId: 11155111,
      accountChainId: 296,
      account: owner.address,
      expiresAt: 1798761600,
    });
    expect(td.domain).toEqual({ name: "ENS Name Owned Accounts", version: "1", chainId: 11155111 });
    expect("verifyingContract" in td.domain).toBe(false);
    const manual = keccak256(
      concat([
        "0x1901",
        domainSeparator({ domain: td.domain }),
        hashStruct({ data: td.message, primaryType: "Consent", types: td.types }),
      ]),
    );
    expect(hashTypedData(td)).toBe(manual);
    const sig = await owner.signTypedData(td);
    expect((await recoverTypedDataAddress({ ...td, signature: sig })).toLowerCase()).toBe(
      owner.address.toLowerCase(),
    );

    const proof = encodeAccountProof(1798761600, sig);
    const [exp, s] = decodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], proof);
    expect(exp).toBe(BigInt(1798761600));
    expect(s).toBe(sig);
  });
});

describe("ENSIP-31", () => {
  const LIST =
    "0x00010000010114a0b86991c6218b36c1d19d4a2e9eb0ce3606eb480001000002210514833589fcd6edb6e08f4c7c32d4f71b54bda0291300010000010100";
  const ENTRIES = [
    { chainId: 1, token: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48" },
    { chainId: 8453, token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" },
    { chainId: 1 },
  ] as const;

  it("encodes the spec example", () => {
    expect(encodePaymentPreference([...ENTRIES])).toBe(LIST);
    expect(encodePaymentPreference([])).toBe("0x");
  });

  it("decodes the spec example", () => {
    expect(decodePaymentPreference(LIST)).toEqual(ENTRIES);
    expect(() => decodePaymentPreference(LIST + "01")).toThrow();
  });
});

describe("project-defined keys", () => {
  it("formats pq-key and agent-log", () => {
    expect(PQ_KEY_RECORD("ML-DSA-65")).toBe("pq-key[ml-dsa-65]");
    expect(PQ_KEY_RECORD("ML-DSA-44")).toBe("pq-key[ml-dsa-44]");
    expect(AGENT_LOG_RECORD).toBe("agent-log");
  });

  it("formats and parses log pointers", () => {
    expect(formatLogPointer("testnet", "0.0.123")).toBe("hedera:testnet:0.0.123");
    expect(parseLogPointer("hedera:mainnet:0.0.4567")).toEqual({
      network: "mainnet",
      topicId: "0.0.4567",
    });
    expect(parseLogPointer(formatLogPointer("testnet", "1.2.3"))).toEqual({
      network: "testnet",
      topicId: "1.2.3",
    });
    for (const bad of [
      "hedera:previewnet:0.0.1",
      "hedera:testnet:0.0",
      "hedera:testnet:0.0.01",
      "testnet:0.0.1",
      " hedera:testnet:0.0.1",
      "hedera:testnet:0.0.1x",
    ]) {
      expect(() => parseLogPointer(bad), bad).toThrow();
    }
    expect(() => formatLogPointer("testnet", "abc")).toThrow();
  });
});

describe("dnsEncodeName", () => {
  it("encodes in DNS wire format after normalization", () => {
    expect(dnsEncodeName("awkweb.eth")).toBe("0x0661776b7765620365746800");
    expect(dnsEncodeName("Alpha.Lattice.ETH")).toBe(dnsEncodeName("alpha.lattice.eth"));
    expect(dnsEncodeName("alpha.lattice.eth")).toBe(
      "0x05616c706861076c61747469636503657468" + "00",
    );
    expect(dnsEncodeName("")).toBe("0x00");
  });

  it("handles multi-byte labels and long labels without hashing", () => {
    expect(dnsEncodeName("é.eth")).toBe("0x02c3a90365746800");
    const long = "a".repeat(100);
    expect(dnsEncodeName(`${long}.eth`)).toBe(`0x64${"61".repeat(100)}0365746800`);
    expect(() => dnsEncodeName(`${"a".repeat(256)}.eth`)).toThrow();
  });

  it("rejects empty labels", () => {
    expect(() => dnsEncodeName("a..eth")).toThrow();
  });
});
