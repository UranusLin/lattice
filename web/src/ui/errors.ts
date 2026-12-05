/**
 * Contract errors and wallet errors in plain sentences.
 * Error names and arguments are the vault's (contracts/README.md, "Errors").
 */
import { BaseError, ContractFunctionRevertedError, decodeErrorResult, type Hex } from "viem";
import { vaultAbi } from "../lib/chain/vault-abi";
import { formatAsset, formatUtc } from "./format";

const hbar = (v: unknown) => `${formatAsset(BigInt(v as bigint), "HBAR").full} HBAR`;

const USDC_TOKENS = new Set(["0x0000000000000000000000000000000000001549"]);
/** Token amounts in words: USDC in USDC; any other token in base units (its decimals are unknown here). */
function tokenAmount(token: unknown, v: unknown): string {
  const t = String(token).toLowerCase();
  if (USDC_TOKENS.has(t)) return `${formatAsset(BigInt(v as bigint), "USDC").full} USDC`;
  return `${BigInt(v as bigint).toString()} base units`;
}

/** One sentence per vault error. Unknown names fall through to a generic sentence that keeps the name. */
export function vaultErrorMessage(name: string, args: readonly unknown[] = []): string {
  switch (name) {
    case "NotOwner":
      return "Only the vault owner's wallet can do this. Connect the owner address.";
    case "NotAgent":
      return "Only the agent's address can do this.";
    case "AgentExpired":
      return "The agent's authority has expired. The owner must set the agent again.";
    case "Paused":
      return "The vault is paused. Unpause it before trading or approving.";
    case "Reentrancy":
      return "The call re-entered the vault and was refused.";
    case "UnsupportedPair":
      return "This trade does not have HBAR on exactly one side.";
    case "TokenNotAllowed":
      return `The token ${String(args[0] ?? "")} is not on the vault's allowlist.`.replace(
        " .",
        ".",
      );
    case "ZeroMinOut":
      return "The trade has no minimum output, so it was refused.";
    case "OverTradeLimit":
      return args.length >= 2
        ? `This trade is worth ${hbar(args[0])}; the agent may move at most ${hbar(args[1])} per trade.`
        : "This trade is above the per-trade limit.";
    case "OverDailyLimit":
      return args.length >= 2
        ? `Today's usage would reach ${hbar(args[0])}, above the daily limit of ${hbar(args[1])}.`
        : "This trade would exceed today's limit.";
    case "Cooldown":
      return args.length >= 1
        ? `The cooldown has not elapsed. The next rebalance is allowed at ${formatUtc(Number(args[0]))}.`
        : "The cooldown since the last rebalance has not elapsed.";
    case "DeadlinePassed":
      return "The trade's deadline has passed.";
    case "InsufficientOutput":
      return "The swap returned less than the minimum output; the price moved too far.";
    case "ProposalNotPending":
      return `Proposal ${String(args[0] ?? "")} is no longer pending: it was already approved, rejected or never existed.`.replace(
        "  ",
        " ",
      );
    case "ProposalExpired":
      return `Proposal ${String(args[0] ?? "")} has expired (proposals last one hour).`.replace(
        "  ",
        " ",
      );
    case "BadPqSignature":
      return "The vault rejected the post-quantum signature. The key you signed with is not the vault's owner key, or the digest changed (another owner action happened first).";
    case "AssociateFailed":
      return `Hedera refused the token association (code ${String(args[0] ?? "?")}).`;
    case "WrongFee":
      return args.length >= 2
        ? `The trade uses pool fee ${String(args[0])}, but the vault pins this token to fee ${String(args[1])}.`
        : "The trade uses a pool fee the vault does not allow for this token.";
    case "OverTokenTradeLimit":
      return args.length >= 3
        ? `This trade sells ${tokenAmount(args[0], args[1])}; the agent may sell at most ${tokenAmount(args[0], args[2])} of it per trade.`
        : "This trade sells more of the token than the per-trade limit allows.";
    case "OverTokenDailyLimit":
      return args.length >= 3
        ? `Today's sales of the token would reach ${tokenAmount(args[0], args[1])}, above its daily limit of ${tokenAmount(args[0], args[2])}.`
        : "This trade would exceed the token's daily limit.";
    case "TransferFailed":
      return "A transfer from the vault failed.";
    default:
      return `The vault refused the call (${name}).`;
  }
}

/** Decodes raw revert data (e.g. a mirror node `error_message`) with the vault ABI. */
export function decodeRevertData(data: string | null | undefined): string | null {
  if (!data || !/^0x[0-9a-fA-F]{8,}$/.test(data)) return null;
  try {
    const r = decodeErrorResult({ abi: vaultAbi, data: data as Hex });
    return vaultErrorMessage(r.errorName, (r.args ?? []) as readonly unknown[]);
  } catch {
    return null;
  }
}

type WithCode = {
  code?: unknown;
  message?: unknown;
  shortMessage?: unknown;
  details?: unknown;
  cause?: unknown;
};

function walkCodes(e: unknown, depth = 0): number[] {
  if (!e || typeof e !== "object" || depth > 6) return [];
  const w = e as WithCode;
  const own = typeof w.code === "number" ? [w.code] : [];
  return [...own, ...walkCodes(w.cause, depth + 1)];
}

/** Any error from viem, the wallet, or fetch -> one sentence for the user. */
export function describeError(e: unknown): string {
  const codes = walkCodes(e);
  if (codes.includes(4001)) return "You cancelled the request in your wallet.";
  if (codes.includes(4902))
    return "Your wallet does not know Hedera testnet yet. Add it and try again.";
  if (codes.includes(-32002))
    return "Your wallet already has a request open. Check the wallet window.";
  if (e instanceof BaseError) {
    const reverted = e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (reverted instanceof ContractFunctionRevertedError) {
      if (reverted.data?.errorName)
        return vaultErrorMessage(
          reverted.data.errorName,
          (reverted.data.args ?? []) as readonly unknown[],
        );
      const fromRaw = decodeRevertData(reverted.raw);
      if (fromRaw) return fromRaw;
      if (reverted.reason) return `The vault refused the call: ${reverted.reason}.`;
      return "The vault refused the call without a reason.";
    }
    const short = e.shortMessage || e.message;
    if (/user (rejected|denied)/i.test(short)) return "You cancelled the request in your wallet.";
    return short.split("\n")[0];
  }
  if (e instanceof Error) {
    if (/user (rejected|denied)/i.test(e.message))
      return "You cancelled the request in your wallet.";
    return e.message.split("\n")[0];
  }
  if (e && typeof e === "object" && typeof (e as WithCode).message === "string")
    return String((e as WithCode).message);
  return String(e);
}
