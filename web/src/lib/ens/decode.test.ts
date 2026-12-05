import { getAddress, hashDomain, keccak256, namehash, stringToHex, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import {
  CONSENT_DOMAIN_NAME,
  consentTypedData,
  encodeAccountProof,
  encodeAccounts,
  encodeAccountsChains,
} from "../ensip";
import { generateKey } from "../pq";
import {
  decodeAccountProof,
  decodeAccounts,
  decodeAccountsChains,
  decodePqKey,
  verifyConsentProof,
} from "./decode";

const NODE = namehash("treasurer.latticefleet.eth");
const SEPOLIA = 11155111;
const NOW = BigInt(1_800_000_000);
const YEAR = BigInt(365 * 86400);

async function signed(
  expiresAt = NOW + YEAR,
  opts: { node?: Hex; nameChainId?: number; accountChainId?: number } = {},
) {
  const acct = privateKeyToAccount(generatePrivateKey());
  const signature = await acct.signTypedData(
    consentTypedData({
      node: opts.node ?? NODE,
      nameChainId: opts.nameChainId ?? SEPOLIA,
      accountChainId: opts.accountChainId ?? 296,
      account: acct.address,
      expiresAt,
    }),
  );
  return { acct, proof: { expiresAt, signature } };
}

describe("ENSIP-28 constants (spec values)", () => {
  it("Consent type hash and Sepolia domain separator", () => {
    expect(
      keccak256(
        stringToHex(
          "Consent(bytes32 node,uint256 accountChainId,address account,uint256 expiresAt)",
        ),
      ),
    ).toBe("0x8dff32c14409d396587044aa7663b77f60b1d374ec13710f3f0acdc3a810a94d");
    const domain = consentTypedData({
      node: NODE,
      nameChainId: SEPOLIA,
      accountChainId: 296,
      account: "0x0000000000000000000000000000000000000001",
      expiresAt: 1,
    }).domain;
    expect(domain.name).toBe(CONSENT_DOMAIN_NAME);
    expect(
      hashDomain({
        domain: { ...domain, chainId: BigInt(domain.chainId) },
        types: {
          EIP712Domain: [
            { name: "name", type: "string" },
            { name: "version", type: "string" },
            { name: "chainId", type: "uint256" },
          ],
        },
      }),
    ).toBe("0x0e8de794261382cbb6e04b05bebc36d7e32e3461ee7f992d81fb7236a1419cd6");
  });
});

describe("verifyConsentProof (EOA)", () => {
  it("accepts a fresh proof from the account", async () => {
    const { acct, proof } = await signed();
    const r = await verifyConsentProof({
      node: NODE,
      nameChainId: SEPOLIA,
      accountChainId: 296,
      account: acct.address,
      proof,
      now: NOW,
    });
    expect(r).toEqual({ valid: true, signer: acct.address, expiresAt: proof.expiresAt });
  });

  it("round-trips through the record encoding", async () => {
    const { acct, proof } = await signed();
    const decoded = decodeAccountProof(encodeAccountProof(proof.expiresAt, proof.signature));
    const r = await verifyConsentProof({
      node: NODE,
      nameChainId: SEPOLIA,
      accountChainId: 296,
      account: acct.address,
      proof: decoded,
      now: NOW,
    });
    expect(r.valid).toBe(true);
  });

  it("rejects expiry edge cases", async () => {
    const { acct, proof } = await signed();
    const base = { node: NODE, nameChainId: SEPOLIA, accountChainId: 296, account: acct.address };
    expect((await verifyConsentProof({ ...base, proof, now: proof.expiresAt })).valid).toBe(false); // at expiry
    expect(
      (await verifyConsentProof({ ...base, proof: { ...proof, expiresAt: BigInt(0) }, now: NOW }))
        .valid,
    ).toBe(false);
    expect(
      (await verifyConsentProof({ ...base, proof: { ...proof, signature: "0x" }, now: NOW })).valid,
    ).toBe(false);
    expect((await verifyConsentProof({ ...base, proof: null, now: NOW })).valid).toBe(false);
    const far = await signed(NOW + BigInt(3) * YEAR);
    const r = await verifyConsentProof({
      ...base,
      account: far.acct.address,
      proof: far.proof,
      now: NOW,
    });
    expect(r).toMatchObject({ valid: false, reason: "expiresAt more than two years ahead" });
  });

  it("binds node, name chain, account chain and account", async () => {
    const { acct, proof } = await signed();
    const base = {
      node: NODE,
      nameChainId: SEPOLIA,
      accountChainId: 296,
      account: acct.address,
      proof,
      now: NOW,
    };
    expect((await verifyConsentProof({ ...base, node: namehash("other.eth") })).valid).toBe(false);
    expect((await verifyConsentProof({ ...base, nameChainId: 1 })).valid).toBe(false);
    expect((await verifyConsentProof({ ...base, accountChainId: 295 })).valid).toBe(false);
    const other = privateKeyToAccount(generatePrivateKey()).address;
    expect(await verifyConsentProof({ ...base, account: other })).toMatchObject({
      valid: false,
      reason: "signer is not the account",
    });
    expect(
      (
        await verifyConsentProof({
          ...base,
          proof: { ...proof, expiresAt: proof.expiresAt + BigInt(1) },
        })
      ).valid,
    ).toBe(false);
  });

  it("reports a garbage signature instead of throwing", async () => {
    const { acct } = await signed();
    const r = await verifyConsentProof({
      node: NODE,
      nameChainId: SEPOLIA,
      accountChainId: 296,
      account: acct.address,
      proof: { expiresAt: NOW + YEAR, signature: "0x1234" },
      now: NOW,
    });
    expect(r.valid).toBe(false);
  });
});

describe("record decoders", () => {
  it("decodes accounts and accounts-chains", () => {
    const addrs = [
      "0x2222222222222222222222222222222222222222",
      "0xAbCdEf0000000000000000000000000000000001",
    ] as const;
    expect(decodeAccounts(encodeAccounts(addrs))).toEqual(addrs.map((a) => getAddress(a)));
    expect(decodeAccounts("0x")).toEqual([]);
    expect(decodeAccounts(null)).toEqual([]);
    expect(() => decodeAccounts("0x1234")).toThrow();
    expect(() => decodeAccounts(`0x01${"0".repeat(62)}`)).toThrow(/high bytes/);
    expect(decodeAccountsChains(encodeAccountsChains([296, 11155111]))).toEqual([
      BigInt(296),
      BigInt(11155111),
    ]);
  });

  it("decodes the pq key and checks its length", () => {
    const { publicKey } = generateKey("ML-DSA-65");
    const hex = `0x${Buffer.from(publicKey).toString("hex")}` as Hex;
    expect(decodePqKey("ML-DSA-65", hex)?.publicKey).toEqual(publicKey);
    expect(decodePqKey("ML-DSA-65", "0x")).toBeNull();
    expect(() => decodePqKey("ML-DSA-44", hex)).toThrow(/1312 bytes/);
  });

  it("empty proof record is no proof", () => {
    expect(decodeAccountProof("0x")).toBeNull();
  });
});
