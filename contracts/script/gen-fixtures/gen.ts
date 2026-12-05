// Generates the ML-DSA fixtures under contracts/test/fixtures/ with @noble/post-quantum.
//   cd contracts/script/gen-fixtures && pnpm install && node gen.ts
// Deterministic: fixed key seed, deterministic signing (extraEntropy: false), so the output is byte-identical
// on every run. Signatures are FIPS 204 pure ML-DSA with an empty context, the mode the ZKNOX verifiers check.
//
// The vault digests are computed here with the same encoding as Vault._digest and must match what
// test/VaultPq.t.sol reads from the vault it deploys at the fixed addresses below; that test asserts the
// equality, so a change to the Vault digest encoding or to these constants shows up as a failing assert.
import { ml_dsa44, ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { keccak_256, sha3_256 } from '@noble/hashes/sha3.js';
import { writeFileSync, mkdirSync } from 'node:fs';
import { ML_DSA_44, ML_DSA_65, expandPublicKey, type Params } from './expand-key.ts';

const hex = (b: Uint8Array): string => '0x' + Buffer.from(b).toString('hex');
const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
const fromHex = (h: string): Uint8Array => Uint8Array.from(Buffer.from(h.replace(/^0x/, ''), 'hex'));
const word = (v: bigint | string): Uint8Array => {
  const n = typeof v === 'string' ? BigInt(v) : v;
  return fromHex(n.toString(16).padStart(64, '0'));
};
const enc = (...words: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(32 * words.length);
  words.forEach((w, i) => out.set(w, 32 * i));
  return out;
};
const kc = (b: Uint8Array): Uint8Array => keccak_256(b);

// ---- constants shared with test/VaultPq.t.sol -------------------------------------------------------------
const CHAIN_ID = 31337n;
const VAULT = '0x1a77000000000000000000000000000000000001';
const TOKEN = '0x1a77000000000000000000000000000000000002';
const AGENT = '0x1a77000000000000000000000000000000000003';
const T0 = 1_765_000_000n;
const AGENT_EXPIRY = T0 + 30n * 86400n;
const HBAR = 100_000_000n; // tinybars
const TRADE = { tokenIn: 0n, tokenOut: TOKEN, fee: 1500n, amountIn: 500n * HBAR, minOut: 500n * HBAR, deadline: T0 + 7200n };
const PROPOSAL_ID = 1n;
// TokenConfig for TOKEN (token units, 6 decimals); cfg.allowed is not part of the digest
const TOKEN_FEE = 1500n;
const TOKEN_MAX_IN = 1_000_000_000n;
const TOKEN_DAILY_IN = 1_500_000_000n;

const TAG_ALLOW_TOKEN = kc(utf8('LATTICE_ALLOW_TOKEN'));
const TAG_SET_AGENT = kc(utf8('LATTICE_SET_AGENT'));
const TAG_APPROVE = kc(utf8('LATTICE_APPROVE'));
const vaultDigest = (tag: Uint8Array, nonce: bigint, payloadHash: Uint8Array) =>
  kc(enc(tag, word(CHAIN_ID), word(VAULT), word(nonce), payloadHash));

// allowToken at nonce 0, setAgent at nonce 1, then approve(1) at nonce 2
const ALLOW_TOKEN_DIGEST = vaultDigest(
  TAG_ALLOW_TOKEN,
  0n,
  kc(enc(word(TOKEN), word(TOKEN_FEE), word(TOKEN_MAX_IN), word(TOKEN_DAILY_IN))),
);
const SET_AGENT_DIGEST = vaultDigest(TAG_SET_AGENT, 1n, kc(enc(word(AGENT), word(AGENT_EXPIRY))));
const tradeHash = kc(
  enc(word(TRADE.tokenIn), word(TRADE.tokenOut), word(TRADE.fee), word(TRADE.amountIn), word(TRADE.minOut), word(TRADE.deadline)),
);
const APPROVE_DIGEST = vaultDigest(TAG_APPROVE, 2n, kc(enc(word(PROPOSAL_ID), tradeHash)));

// ---- adapter fixtures ---------------------------------------------------------------------------------------
const DIGEST = kc(utf8('lattice adapter fixture digest'));

function make(p: Params, alg: typeof ml_dsa44, seedLabel: string) {
  const seed = sha3_256(utf8(seedLabel));
  const { publicKey, secretKey } = alg.keygen(seed);
  const sign = (m: Uint8Array) => {
    const s = alg.sign(m, secretKey, { extraEntropy: false });
    if (!alg.verify(s, m, publicKey)) throw new Error('noble self-verify failed');
    return hex(s);
  };
  const expanded = fromHex(expandPublicKey(p, publicKey));
  return {
    scheme: p.name,
    publicKey: hex(publicKey),
    expandedKey: hex(expanded),
    expandedKeyHash: hex(kc(expanded)),
    expandedKeyLength: expanded.length,
    digest: hex(DIGEST),
    signature: sign(DIGEST),
    allowTokenDigest: hex(ALLOW_TOKEN_DIGEST),
    allowTokenSignature: sign(ALLOW_TOKEN_DIGEST),
    setAgentDigest: hex(SET_AGENT_DIGEST),
    setAgentSignature: sign(SET_AGENT_DIGEST),
    approveDigest: hex(APPROVE_DIGEST),
    approveSignature: sign(APPROVE_DIGEST),
  };
}

const outDir = new URL('../../test/fixtures/', import.meta.url);
mkdirSync(outDir, { recursive: true });
for (const [p, alg, file, label] of [
  [ML_DSA_44, ml_dsa44, 'mldsa44.json', 'lattice fixture key ML-DSA-44'],
  [ML_DSA_65, ml_dsa65, 'mldsa65.json', 'lattice fixture key ML-DSA-65'],
  // a second, unrelated key per level for the wrong-key-store tests
  [ML_DSA_44, ml_dsa44, 'mldsa44-other.json', 'lattice fixture other key ML-DSA-44'],
  [ML_DSA_65, ml_dsa65, 'mldsa65-other.json', 'lattice fixture other key ML-DSA-65'],
] as const) {
  const fx = make(p, alg, label);
  writeFileSync(new URL(file, outDir), JSON.stringify(fx, null, 2) + '\n');
  console.log(`${p.name} -> test/fixtures/${file} (expanded key ${fx.expandedKeyLength} B)`);
}
