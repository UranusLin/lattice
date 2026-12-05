/**
 * Render the ERC-8004 agent registration file (served at `${siteUrl}/agent.json`) from the ENS config.
 *
 *   pnpm tsx scripts/erc8004-file.ts --config ens.config.json [--out <path>]
 *
 * Prints to stdout unless --out is given. The web app can import renderRegistrationFile() from
 * src/lib/ens/erc8004.ts and serve the same JSON directly. The file names the ENS name in an "ENS"
 * service entry: the registry-side half of the ENSIP-25 link. `registrations` is filled once
 * erc8004.agentId is set in the config.
 */
import { ensConfigSchema } from "../src/lib/ens/config";
import { agentUri, renderRegistrationFile } from "../src/lib/ens/erc8004";
import { args, readJson, writeJson } from "./ens-lib";

const a = args({ config: { type: "string" }, out: { type: "string" } });
if (a.help || !a.config) {
  console.log("usage: tsx scripts/erc8004-file.ts --config ens.config.json [--out <path>]");
  process.exit(a.help ? 0 : 1);
}
const cfg = ensConfigSchema.parse(readJson(a.config));
const file = renderRegistrationFile(cfg);
if (a.out) {
  writeJson(a.out, file);
  console.error(`wrote ${a.out} (serve it at ${agentUri(cfg)})`);
} else {
  console.log(JSON.stringify(file, null, 2));
}
if (file.registrations.length === 0)
  console.error("note: erc8004.agentId is not set yet, so `registrations` is empty");
