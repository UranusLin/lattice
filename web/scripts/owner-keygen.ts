/**
 * Generates the vault OWNER's ML-DSA key and writes it to web/.secrets/owner-mldsa.json
 * ({ alg, publicKey, secretKey } base64, mode 600, git-ignored). Refuses to overwrite.
 * Prints only public data: the algorithm and the keccak256 of the expanded key (what MlDsaKeyStore is sealed with).
 *
 *   pnpm tsx scripts/owner-keygen.ts [--alg ML-DSA-44]      (default ML-DSA-65, or PQ_LEVEL)
 */
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { generateKey, isPqAlg, toBase64, type PqAlg } from "../src/lib/pq";
import { expandedKeyHash, expandPublicKey } from "../src/lib/mldsa-expand";
import { OWNER_KEY_FILE, SECRETS_DIR, loadEnv, parseArgs } from "./lib/hedera";
import { pqLevel } from "./lib/owner-key";

loadEnv();
const args = parseArgs();
const algOpt = args.opts.get("alg");
if (algOpt !== undefined && !isPqAlg(algOpt))
  throw new Error("--alg must be ML-DSA-65 or ML-DSA-44");
const alg: PqAlg = algOpt ?? pqLevel();

if (existsSync(OWNER_KEY_FILE)) {
  console.error(
    `refusing to overwrite ${OWNER_KEY_FILE}; move it away first if you really want a new owner key`,
  );
  process.exit(1);
}

const { publicKey, secretKey } = generateKey(alg);
mkdirSync(SECRETS_DIR, { recursive: true, mode: 0o700 });
chmodSync(SECRETS_DIR, 0o700);
writeFileSync(
  OWNER_KEY_FILE,
  JSON.stringify({ alg, publicKey: toBase64(publicKey), secretKey: toBase64(secretKey) }, null, 2) +
    "\n",
  { mode: 0o600, flag: "wx" },
);
chmodSync(OWNER_KEY_FILE, 0o600);

console.log(`owner ${alg} key written to ${OWNER_KEY_FILE} (mode 600)`);
console.log(`expanded key hash: ${expandedKeyHash(expandPublicKey(alg, publicKey))}`);
