import {
  ContractFunctionRevertedError,
  encodeErrorResult,
  type Address,
  type PublicClient,
} from "viem";
import { describe, expect, it } from "vitest";
import { encodeEvm } from "../erc7930";
import { ensConfigSchema } from "./config";
import { erc8004IdentityRegistryAbi } from "./contracts";
import { HEDERA_REGISTRY_7930, renderRegistrationFile } from "./erc8004";
import { fetchRegistrationFile, fileNamesEns, verifyRegistration } from "./registration";
import example from "../../../ens.config.example.json";

const NAME = "treasurer.latticefleet.eth";
const OWNER: Address = "0x6ad1b951Bd2Eb04c6515ccDDBba08542806751Ac";
const URI = "https://lattice.example/agent.json";
const HINT = { registry7930: HEDERA_REGISTRY_7930, agentId: "318" };
const FILE = renderRegistrationFile({
  ...ensConfigSchema.parse(example),
  erc8004: { agentId: "318" },
});

function fakeClient(opts: { missing?: boolean; uri?: string } = {}): PublicClient {
  return {
    readContract: async ({ functionName }: { functionName: string }) => {
      if (opts.missing) {
        throw new ContractFunctionRevertedError({
          abi: erc8004IdentityRegistryAbi,
          functionName,
          data: encodeErrorResult({
            abi: erc8004IdentityRegistryAbi,
            errorName: "ERC721NonexistentToken",
            args: [BigInt(318)],
          }),
        });
      }
      return functionName === "ownerOf" ? OWNER : (opts.uri ?? URI);
    },
  } as unknown as PublicClient;
}

const fakeFetch =
  (body: string | Uint8Array, init: ResponseInit = {}): typeof fetch =>
  async () =>
    new Response(body as BodyInit, init);

const base = { registryClient: fakeClient(), nameRecordValue: "1" };

describe("verifyRegistration", () => {
  it("ok when the file names this ENS name", async () => {
    const r = await verifyRegistration(NAME, HINT, {
      ...base,
      fetch: fakeFetch(JSON.stringify(FILE)),
    });
    expect(r).toEqual({ nameRecord: true, registry: "ok", owner: OWNER, uri: URI });
  });

  it("matches the name case-insensitively after normalisation", async () => {
    const r = await verifyRegistration("Treasurer.LatticeFleet.eth", HINT, {
      ...base,
      fetch: fakeFetch(JSON.stringify(FILE)),
    });
    expect(r.registry).toBe("ok");
  });

  it("reports a file that names another ENS name", async () => {
    const other = { ...FILE, services: [{ name: "ENS", endpoint: "someone.eth", version: "v1" }] };
    const r = await verifyRegistration(NAME, HINT, {
      ...base,
      fetch: fakeFetch(JSON.stringify(other)),
    });
    expect(r.registry).toBe("file-does-not-name-this-ens");
    expect(r.owner).toBe(OWNER);
  });

  it("404 is file-unreachable", async () => {
    const r = await verifyRegistration(NAME, HINT, {
      ...base,
      fetch: fakeFetch("nope", { status: 404 }),
    });
    expect(r).toMatchObject({ registry: "file-unreachable", detail: "HTTP 404" });
  });

  it("oversize body is file-unreachable", async () => {
    const big = JSON.stringify({ ...FILE, pad: "x".repeat(70_000) });
    const r = await verifyRegistration(NAME, HINT, { ...base, fetch: fakeFetch(big) });
    expect(r).toMatchObject({ registry: "file-unreachable", detail: "larger than 65536 bytes" });
    const declared = await verifyRegistration(NAME, HINT, {
      ...base,
      fetch: fakeFetch("{}", { headers: { "content-length": "999999" } }),
    });
    expect(declared.registry).toBe("file-unreachable");
  });

  it("non-JSON is file-unreachable", async () => {
    const r = await verifyRegistration(NAME, HINT, {
      ...base,
      fetch: fakeFetch("<html>hi</html>"),
    });
    expect(r).toMatchObject({
      registry: "file-unreachable",
      detail: "registration file is not JSON",
    });
  });

  it("missing agent id is no-such-agent", async () => {
    const r = await verifyRegistration(NAME, HINT, {
      ...base,
      registryClient: fakeClient({ missing: true }),
      fetch: fakeFetch(JSON.stringify(FILE)),
    });
    expect(r).toMatchObject({ nameRecord: true, registry: "no-such-agent" });
  });

  it("a CORS / network failure comes back as file-unreachable, not a throw", async () => {
    const corsFail: typeof fetch = async () => {
      throw new TypeError("Failed to fetch");
    };
    const r = await verifyRegistration(NAME, HINT, { ...base, fetch: corsFail });
    expect(r).toMatchObject({ registry: "file-unreachable" });
    expect(r.detail).toMatch(/Failed to fetch/);
  });

  it("times out", async () => {
    const hang: typeof fetch = (_u, init) =>
      new Promise((_, reject) =>
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        ),
      );
    const r = await verifyRegistration(NAME, HINT, { ...base, fetch: hang, timeoutMs: 20 });
    expect(r).toMatchObject({ registry: "file-unreachable", detail: "timed out" });
  });

  it("accepts base64 JSON data: URIs and refuses non-https URLs", async () => {
    const b64 = btoa(JSON.stringify(FILE));
    const ok = await verifyRegistration(NAME, HINT, {
      ...base,
      registryClient: fakeClient({ uri: `data:application/json;base64,${b64}` }),
    });
    expect(ok.registry).toBe("ok");
    const http = await verifyRegistration(NAME, HINT, {
      ...base,
      registryClient: fakeClient({ uri: "http://lattice.example/agent.json" }),
      fetch: fakeFetch(JSON.stringify(FILE)),
    });
    expect(http).toMatchObject({ registry: "file-unreachable" });
    expect(http.detail).toMatch(/only https/);
  });

  it("unsupported chains and an unset name record", async () => {
    const r = await verifyRegistration(
      NAME,
      { registry7930: encodeEvm(8453, "0x8004A818BFB912233c491871b3d84c89A494BD9e"), agentId: "1" },
      { nameRecordValue: null },
    );
    expect(r).toMatchObject({ nameRecord: false, registry: "unsupported-chain" });
  });

  it("bad hints are errors, not throws", async () => {
    expect(
      (await verifyRegistration(NAME, { registry7930: "0x12", agentId: "1" }, base)).registry,
    ).toBe("error");
    expect((await verifyRegistration(NAME, { ...HINT, agentId: "x" }, base)).registry).toBe(
      "error",
    );
  });
});

describe("registration file helpers", () => {
  it("fileNamesEns reads the ENS service that renderRegistrationFile writes", () => {
    expect(fileNamesEns(FILE, NAME)).toBe(true);
    expect(
      fileNamesEns({ services: [{ name: "ens", endpoint: " TREASURER.latticefleet.eth " }] }, NAME),
    ).toBe(true);
    expect(fileNamesEns({ services: [{ name: "web", endpoint: NAME }] }, NAME)).toBe(false);
    expect(fileNamesEns({ services: "x" }, NAME)).toBe(false);
    expect(fileNamesEns(null, NAME)).toBe(false);
  });

  it("rejects data: URIs that are not base64 JSON", async () => {
    expect(await fetchRegistrationFile("data:application/json,{}")).toMatchObject({ ok: false });
    expect(await fetchRegistrationFile(`data:text/html;base64,${btoa("{}")}`)).toMatchObject({
      ok: false,
    });
    expect(await fetchRegistrationFile("data:application/json;base64,!!!")).toMatchObject({
      ok: false,
    });
  });
});
