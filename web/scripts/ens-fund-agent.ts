// Sends a little Sepolia ETH from the ENS owner to the agent so it can make its delegated record write.
import { createWalletClient, createPublicClient, http, parseEther, isAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

try {
  process.loadEnvFile(".env");
} catch {
  /* env may already be loaded */
}
async function main() {
  const to = process.argv[2];
  const amount = process.argv[3] ?? "0.002";
  if (!to || !isAddress(to)) throw new Error("usage: ens-fund-agent.ts <agent address> [eth]");
  const key = process.env.ENS_OWNER_PRIVATE_KEY as `0x${string}` | undefined;
  if (!key) throw new Error("ENS_OWNER_PRIVATE_KEY is not set");
  const rpc = process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com";
  const account = privateKeyToAccount(key);
  const wallet = createWalletClient({ account, chain: sepolia, transport: http(rpc) });
  const pub = createPublicClient({ chain: sepolia, transport: http(rpc) });
  const hash = await wallet.sendTransaction({ to, value: parseEther(amount) });
  await pub.waitForTransactionReceipt({ hash });
  console.log(`sent ${amount} ETH to ${to}: https://sepolia.etherscan.io/tx/${hash}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
