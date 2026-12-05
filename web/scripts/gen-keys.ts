/**
 * Generates the agent's keys:
 * - an ECDSA (secp256k1) key: its Hedera account, the vault's `agent`, the HCS submit key;
 * - an ML-DSA-65 key pair: signs the decision records.
 *
 * Appends AGENT_ECDSA_PRIVATE_KEY and AGENT_MLDSA_SECRET_KEY (base64) to the env file only when
 * BOTH names are absent (never overwrites, never half-writes). Writes the ML-DSA public key to
 * agent-public.json. Prints only public values: the agent address and the public key hash.
 *
 *   pnpm tsx scripts/gen-keys.ts [--target-env .env] [--public-file agent-public.json]
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { keccak256 } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { generateKey, toBase64 } from "../src/lib/pq";

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const envFile = resolve(arg("--target-env", ".env"));
const publicFile = resolve(arg("--public-file", "agent-public.json"));
const NAMES = ["AGENT_ECDSA_PRIVATE_KEY", "AGENT_MLDSA_SECRET_KEY"] as const;

function definedNames(file: string): Set<string> {
  if (!existsSync(file)) return new Set();
  const names = new Set<string>();
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (m && m[2].trim().length > 0) names.add(m[1]);
  }
  return names;
}

const present = NAMES.filter((n) => definedNames(envFile).has(n));
if (present.length === NAMES.length) {
  console.log(`${envFile} already defines ${NAMES.join(" and ")}; nothing changed.`);
  process.exit(0);
}
if (present.length > 0) {
  console.error(
    `${envFile} defines ${present.join(", ")} but not the other key. Refusing to generate a mismatched pair; fix the file by hand.`,
  );
  process.exit(1);
}

const ecdsa = generatePrivateKey();
const address = privateKeyToAccount(ecdsa).address;
const ml = generateKey("ML-DSA-65");
const pkHash = keccak256(ml.publicKey);

const existing = existsSync(envFile) ? readFileSync(envFile, "utf8") : "";
const sep = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
appendFileSync(
  envFile,
  `${sep}AGENT_ECDSA_PRIVATE_KEY=${ecdsa}\nAGENT_MLDSA_SECRET_KEY=${toBase64(ml.secretKey)}\n`,
  { mode: 0o600 },
);

writeFileSync(
  publicFile,
  `${JSON.stringify({ agentAddress: address, alg: "ML-DSA-65", publicKey: toBase64(ml.publicKey), publicKeyKeccak256: pkHash }, null, 2)}\n`,
);

console.log(`agent address:        ${address}`);
console.log(`ML-DSA-65 pubkey hash: ${pkHash} (keccak256 of the raw key)`);
console.log(`appended ${NAMES.join(", ")} to ${envFile}; public key written to ${publicFile}`);
console.log(
  "Next: fund the agent address from the Hedera testnet faucet (creates the account), then set HEDERA_OPERATOR_ID or let the agent resolve it from the mirror node.",
);
