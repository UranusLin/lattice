// Generates ML-DSA-44/65 fixtures with @noble/post-quantum for the forge tests.
// Standard FIPS 204 "pure" ML-DSA.Sign (Alg. 2): M' = 0x00 || len(ctx) || ctx || M.
// Run: node gen-fixtures.ts   (Node >= 23 strips TS types natively)
import { ml_dsa44, ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { writeFileSync, mkdirSync } from 'node:fs';
import { ML_DSA_44, ML_DSA_65, expandPublicKey, type Params } from './expand-key.ts';

const hex = (b: Uint8Array): string => '0x' + Buffer.from(b).toString('hex');
const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

// Deterministic key seed and deterministic signing (extraEntropy: false) so fixtures
// are byte-reproducible; hedged vs deterministic signing does not affect verification.
const KEYGEN_SEED = sha256(utf8('lattice pq-verify spike keygen seed'));
const DIGEST = sha256(utf8('vault approval: transfer 1000000 HBAR to 0x1234 (spike)')); // 32-byte digest
const CTX = utf8('lattice-vault-v1');

function make(p: Params, alg: typeof ml_dsa44) {
  const { publicKey, secretKey } = alg.keygen(KEYGEN_SEED);
  const sig = alg.sign(DIGEST, secretKey, { extraEntropy: false }); // empty context (default)
  const sigCtx = alg.sign(DIGEST, secretKey, { context: CTX, extraEntropy: false });
  if (sig.length !== p.sigBytes) throw new Error('unexpected signature length');
  if (!alg.verify(sig, DIGEST, publicKey)) throw new Error('noble self-verify failed');
  if (!alg.verify(sigCtx, DIGEST, publicKey, { context: CTX })) throw new Error('noble ctx self-verify failed');
  if (alg.verify(sigCtx, DIGEST, publicKey)) throw new Error('ctx signature must not verify without ctx');
  return {
    scheme: p.name,
    publicKey: hex(publicKey),
    expandedKey: expandPublicKey(p, publicKey),
    digest: hex(DIGEST),
    signature: hex(sig),
    context: hex(CTX),
    signatureWithContext: hex(sigCtx),
  };
}

mkdirSync(new URL('../fixtures/', import.meta.url), { recursive: true });
for (const [p, alg, file] of [
  [ML_DSA_44, ml_dsa44, 'mldsa44.json'],
  [ML_DSA_65, ml_dsa65, 'mldsa65.json'],
] as const) {
  const fx = make(p, alg);
  writeFileSync(new URL(`../fixtures/${file}`, import.meta.url), JSON.stringify(fx, null, 2) + '\n');
  console.log(`${p.name}: pk ${p.pkBytes} B, expanded key ${(fx.expandedKey.length - 2) / 2} B, sig ${p.sigBytes} B -> fixtures/${file}`);
}
