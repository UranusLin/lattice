// Sends HBAR from the deployer to an address (used to top up the agent's gas balance).
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  isAddress,
  parseEther,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

async function main() {
  try {
    process.loadEnvFile(".env");
  } catch {
    /* env may already be loaded */
  }
  const to = process.argv[2];
  const amount = process.argv[3] ?? "20";
  if (!to || !isAddress(to)) throw new Error("usage: hedera-fund.ts <address> [hbar]");
  const key = process.env.DEPLOYER_PRIVATE_KEY as `0x${string}` | undefined;
  if (!key) throw new Error("DEPLOYER_PRIVATE_KEY is not set");
  const rpc = process.env.HEDERA_RPC_URL ?? "https://testnet.hashio.io/api";
  const chain = defineChain({
    id: 296,
    name: "Hedera Testnet",
    nativeCurrency: { name: "HBAR", symbol: "HBAR", decimals: 18 },
    rpcUrls: { default: { http: [rpc] } },
  });
  const wallet = createWalletClient({
    account: privateKeyToAccount(key),
    chain,
    transport: http(rpc),
  });
  const pub = createPublicClient({ chain, transport: http(rpc) });
  // On the JSON-RPC wire HBAR has 18 decimals (weibars), so parseEther is the right unit here.
  const hash = await wallet.sendTransaction({ to, value: parseEther(amount) });
  await pub.waitForTransactionReceipt({ hash });
  console.log(`sent ${amount} HBAR to ${to}: https://hashscan.io/testnet/transaction/${hash}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
