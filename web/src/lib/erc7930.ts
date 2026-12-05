/**
 * ERC-7930 interoperable address (version 1), binary form, EVM (eip155) only.
 *
 *   Version (2 bytes) = 0x0001
 *   ChainType (2 bytes) = 0x0000 (eip155)
 *   ChainReferenceLength (1 byte) | ChainReference (minimal big-endian chain id)
 *   AddressLength (1 byte) = 0x14 or 0x00 | Address (20 bytes or none)
 *
 * Hex output is always lowercase. Decoding is strict: non-minimal chain references,
 * an empty chain reference, other versions/chain types, address lengths other than
 * 0 or 20, and trailing bytes all throw.
 */
import { isAddress } from "viem";

export type Erc7930Evm = {
  chainId: bigint;
  /** Lowercase 20-byte address; absent means "the chain's native asset / no address". */
  address?: `0x${string}`;
};

export class Erc7930Error extends Error {
  override name = "Erc7930Error";
}

const HEADER = "00010000"; // version 1, chain type eip155

function chainIdHex(chainId: number | bigint): string {
  let id: bigint;
  if (typeof chainId === "number") {
    if (!Number.isSafeInteger(chainId))
      throw new Erc7930Error(`chain id must be an integer: ${chainId}`);
    id = BigInt(chainId);
  } else if (typeof chainId === "bigint") {
    id = chainId;
  } else {
    throw new Erc7930Error("chain id must be a number or bigint");
  }
  if (id < BigInt(1)) throw new Erc7930Error("chain id must be positive");
  let h = id.toString(16);
  if (h.length % 2) h = `0${h}`;
  if (h.length / 2 > 32) throw new Erc7930Error("chain id longer than 32 bytes");
  return h;
}

const byteHex = (n: number) => n.toString(16).padStart(2, "0");

export function encodeEvm(chainId: number | bigint, address?: `0x${string}`): `0x${string}` {
  const ref = chainIdHex(chainId);
  let addr = "";
  if (address !== undefined) {
    if (!isAddress(address, { strict: false }))
      throw new Erc7930Error(`invalid address: ${address}`);
    addr = address.slice(2).toLowerCase();
  }
  return `0x${HEADER}${byteHex(ref.length / 2)}${ref}${byteHex(addr.length / 2)}${addr}`;
}

const HEX_RE = /^0x(?:[0-9a-fA-F]{2})*$/;

/** Read one entry starting at hex offset `pos` (offset into the string without 0x). Returns the entry and the next offset. */
function readOne(h: string, pos: number): { value: Erc7930Evm; next: number } {
  const need = (n: number) => {
    if (pos + n * 2 > h.length) throw new Erc7930Error("truncated interoperable address");
  };
  need(4);
  const version = h.slice(pos, pos + 4);
  if (version !== "0001") throw new Erc7930Error(`unsupported version 0x${version}`);
  const chainType = h.slice(pos + 4, pos + 8);
  if (chainType !== "0000")
    throw new Erc7930Error(`unsupported chain type 0x${chainType} (only eip155)`);
  pos += 8;
  need(1);
  const refLen = parseInt(h.slice(pos, pos + 2), 16);
  pos += 2;
  if (refLen === 0) throw new Erc7930Error("missing chain reference");
  need(refLen);
  const ref = h.slice(pos, pos + refLen * 2);
  pos += refLen * 2;
  if (ref.startsWith("00")) throw new Erc7930Error("non-minimal chain reference");
  need(1);
  const addrLen = parseInt(h.slice(pos, pos + 2), 16);
  pos += 2;
  if (addrLen !== 0 && addrLen !== 20)
    throw new Erc7930Error(`EVM address length must be 0 or 20, got ${addrLen}`);
  need(addrLen);
  const addr = h.slice(pos, pos + addrLen * 2);
  pos += addrLen * 2;
  const value: Erc7930Evm = { chainId: BigInt(`0x${ref}`) };
  if (addrLen) value.address = `0x${addr}`;
  return { value, next: pos };
}

function body(hex: string): string {
  if (typeof hex !== "string" || !HEX_RE.test(hex))
    throw new Erc7930Error("expected 0x-prefixed even-length hex");
  return hex.slice(2).toLowerCase();
}

export function decodeEvm(hex: `0x${string}` | string): Erc7930Evm {
  const h = body(hex);
  const { value, next } = readOne(h, 0);
  if (next !== h.length) throw new Erc7930Error("trailing bytes after interoperable address");
  return value;
}

/** Split a concatenation of interoperable addresses (ENSIP-31). Empty input -> []. Throws on any malformed entry. */
export function splitConcatenated(hex: `0x${string}` | string): Erc7930Evm[] {
  const h = body(hex);
  const out: Erc7930Evm[] = [];
  let pos = 0;
  while (pos < h.length) {
    const { value, next } = readOne(h, pos);
    out.push(value);
    pos = next;
  }
  return out;
}
