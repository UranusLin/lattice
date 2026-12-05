/**
 * Sign the agent's ENSIP-28 consent to be listed as an owned account of its ENS name.
 *
 *   pnpm tsx scripts/ens-consent.ts --name <agent name> [--days 365] [--out agent-consent.json] [--force] [--dry-run]
 *
 * Signed with AGENT_ECDSA_PRIVATE_KEY. EIP-712 domain chainId = 11155111 (where the name's records
 * live), accountChainId = 296 (Hedera testnet, where the account is used). Writes a public JSON file
 * that ens-records reads. Idempotent: an existing file for the same name and account with more than
 * 30 days left is kept unless --force. --dry-run signs with the env key (or a throwaway key) and
 * prints the JSON instead of writing it.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { namehash } from "viem";
import { normalize } from "viem/ens";
import { agentConsentSchema, type AgentConsent } from "../src/lib/ens/config";
import { SEPOLIA_CHAIN_ID } from "../src/lib/ens/contracts";
import { verifyConsentProof } from "../src/lib/ens/decode";
import { consentTypedData } from "../src/lib/ensip";
import { WEB_DIR, args, describeSigner, fail, readJson, signerFromEnv, writeJson } from "./ens-lib";

const ACCOUNT_CHAIN_ID = 296;
const DAY = 86_400;

async function main() {
  const a = args({
    name: { type: "string" },
    days: { type: "string", default: "365" },
    out: { type: "string", default: path.join(WEB_DIR, "agent-consent.json") },
    force: { type: "boolean", default: false },
  });
  if (a.help || !a.name) {
    console.log(
      "usage: tsx scripts/ens-consent.ts --name <agent name> [--days 365] [--out agent-consent.json] [--force] [--dry-run]",
    );
    process.exit(a.help ? 0 : 1);
  }
  const dryRun = a["dry-run"]!;
  const name = normalize(a.name);
  const days = Number(a.days);
  if (!Number.isInteger(days) || days < 1 || days > 730)
    fail("--days must be 1..730 (ENSIP-28 allows at most two years)");
  const signer = signerFromEnv("AGENT_ECDSA_PRIVATE_KEY", dryRun);
  const account = signer.account.address;
  const node = namehash(name);
  const now = BigInt(Math.floor(Date.now() / 1000));
  console.log(`ENSIP-28 consent for ${name}${dryRun ? " [dry run: file not written]" : ""}`);
  console.log(`  ${describeSigner("agent", "AGENT_ECDSA_PRIVATE_KEY", signer)}`);

  if (!a.force && existsSync(a.out!)) {
    const prev = agentConsentSchema.safeParse(readJson(a.out!));
    if (prev.success && prev.data.name === name && prev.data.account === account) {
      const check = await verifyConsentProof({
        node,
        nameChainId: SEPOLIA_CHAIN_ID,
        accountChainId: ACCOUNT_CHAIN_ID,
        account,
        proof: { expiresAt: BigInt(prev.data.expiresAt), signature: prev.data.signature },
        now,
      });
      if (check.valid && check.expiresAt - now > BigInt(30 * DAY)) {
        console.log(
          `  ${a.out} already holds a valid consent until ${new Date(Number(check.expiresAt) * 1000).toISOString()}; nothing to do (--force to re-sign).`,
        );
        return;
      }
    }
  }

  const expiresAt = now + BigInt(days * DAY);
  const signature = await signer.account.signTypedData!(
    consentTypedData({
      node,
      nameChainId: SEPOLIA_CHAIN_ID,
      accountChainId: ACCOUNT_CHAIN_ID,
      account,
      expiresAt,
    }),
  );
  const check = await verifyConsentProof({
    node,
    nameChainId: SEPOLIA_CHAIN_ID,
    accountChainId: ACCOUNT_CHAIN_ID,
    account,
    proof: { expiresAt, signature },
    now,
  });
  if (!check.valid) fail(`self-check failed: ${check.reason}`);
  const out: AgentConsent = {
    standard: "ENSIP-28",
    name,
    node,
    nameChainId: SEPOLIA_CHAIN_ID,
    accountChainId: ACCOUNT_CHAIN_ID,
    account,
    expiresAt: expiresAt.toString(),
    signature,
  };
  if (dryRun) {
    console.log(JSON.stringify(out, null, 2));
    return;
  }
  writeJson(a.out!, out);
  console.log(`  wrote ${a.out} (expires ${new Date(Number(expiresAt) * 1000).toISOString()})`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
