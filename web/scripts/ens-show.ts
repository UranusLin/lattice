/**
 * Resolve an agent name the way the web app does (src/lib/ens/read.ts) and print everything.
 *
 *   pnpm tsx scripts/ens-show.ts --name <name> [--registry7930 0x… --agent-id <id>] [--check-code]
 *
 * --check-code also asks Hedera testnet whether each listed account has code (ENSIP-28 requires
 * ERC-1271 for contract accounts, which this client does not implement).
 */
import { keccak256, toHex, type Hex } from "viem";
import { resolveAgent } from "../src/lib/ens/read";
import { verifyRegistration } from "../src/lib/ens/registration";
import { args, hederaPublic, sepoliaPublic } from "./ens-lib";

async function main() {
  const a = args({
    name: { type: "string" },
    registry7930: { type: "string" },
    "agent-id": { type: "string" },
    "check-code": { type: "boolean", default: false },
  });
  if (a.help || !a.name) {
    console.log(
      "usage: tsx scripts/ens-show.ts --name <name> [--registry7930 0x… --agent-id <id>] [--check-code]",
    );
    process.exit(a.help ? 0 : 1);
  }
  const p = await resolveAgent(a.name, {
    client: sepoliaPublic(),
    ...(a["check-code"] ? { accountChainClient: hederaPublic() } : {}),
    ...(a.registry7930 && a["agent-id"]
      ? { registry7930: a.registry7930 as Hex, agentId: a["agent-id"] }
      : {}),
  });
  const line = (k: string, v: unknown) =>
    console.log(`  ${k.padEnd(28)} ${v === null || v === undefined ? "-" : String(v)}`);
  console.log(p.name);
  line("resolver", p.resolver);
  line("addr (60)", p.addr60);
  line("addr (Hedera testnet)", p.addrHedera);
  for (const [k, v] of Object.entries(p.texts)) line(k, v == null ? null : JSON.stringify(v));
  line(
    "vault (parsed)",
    p.vault ? `${p.vault.address} on chain ${p.vault.chainId}` : (p.vaultError ?? null),
  );
  if (p.registrations.length === 0)
    line("ENSIP-25", "no registration hint (agent-registry text) found");
  for (const r of p.registrations) {
    line("ENSIP-25", `agent ${r.agentId} in ${r.registry} on chain ${r.chainId} (${r.source})`);
    line("  key", r.key);
    line("  name record", r.nameRecordSet ? "set" : "NOT set");
    const v = await verifyRegistration(p.name, r, { nameRecordValue: r.value });
    line(
      "  registry side",
      `${v.registry}${v.owner ? `, owner ${v.owner}` : ""}${v.uri ? `, file ${v.uri}` : ""}${v.detail ? ` (${v.detail})` : ""}`,
    );
    line("  two-way link", v.nameRecord && v.registry === "ok" ? "verified" : "NOT verified");
  }
  line("accounts[296]", p.accounts296.join(", ") || null);
  for (const c of p.accountProofs) {
    line(
      `  proof ${c.account.slice(0, 10)}…`,
      c.valid
        ? `valid until ${new Date(Number(c.expiresAt) * 1000).toISOString()}${c.codeChecked ? " (EOA checked)" : ""}`
        : `INVALID: ${c.reason}`,
    );
  }
  line(
    "payment-preference",
    p.paymentPreference
      ? p.paymentPreference
          .map((e) => (e.token ? `${e.token}@${e.chainId}` : `native@${e.chainId}`))
          .join(", ")
      : null,
  );
  line(
    "pq-key",
    p.pqKey
      ? `${p.pqKey.alg}, ${p.pqKey.publicKey.length} bytes, keccak256 ${keccak256(toHex(p.pqKey.publicKey))}`
      : null,
  );
  for (const e of p.errors) line("record error", e);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
