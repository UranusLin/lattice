import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { chooseConfig, sourceLabel, type ConfigInput } from "./config";
import type { VerifyProfile } from "./verify";

const ENS_VAULT = "0x00000000000000000000000000000000000e0500" as Address;
const SITE_VAULT = "0x5a3bf423b20353ab195f6601500f70ee63fc4f91" as Address;
const pk = { alg: "ML-DSA-65" as const, publicKey: new Uint8Array(1952).fill(1) };
const sitePk = { alg: "ML-DSA-65" as const, publicKey: new Uint8Array(1952).fill(2) };

const profile = (over: Partial<VerifyProfile> = {}): VerifyProfile =>
  ({
    name: "agent.example.eth",
    resolver: "0x00000000000000000000000000000000000000aa",
    addr60: null,
    addrHedera: "0x6ad1b951Bd2Eb04c6515ccDDBba08542806751Ac",
    texts: {
      "agent-context": null,
      "agent-endpoint[web]": null,
      "agent-endpoint[mcp]": null,
      "agent-log": "hedera:testnet:0.0.7",
    },
    registrations: [],
    accounts296: [],
    accountProofs: [],
    paymentPreference: null,
    errors: [],
    pqKey: pk,
    vault: { chainId: 296, address: ENS_VAULT },
    ...over,
  }) as VerifyProfile;

const input = (over: Partial<ConfigInput> = {}): ConfigInput => ({
  name: "agent.example.eth",
  profile: profile(),
  siteKey: sitePk,
  env: { topicId: "0.0.11740091", vault: SITE_VAULT },
  ...over,
});

describe("chooseConfig", () => {
  it("everything from ENS when the name provides it; env values are ignored", () => {
    const c = chooseConfig(input());
    expect(c.ensNote).toBeNull();
    expect(c.key).toMatchObject({ source: "ens", value: pk });
    expect(c.topicId).toEqual({ value: "0.0.7", source: "ens" });
    expect(c.vault).toEqual({ value: ENS_VAULT, source: "ens" });
    expect(sourceLabel(c.vault)).toBe("from ENS");
  });

  it("falls back per record, saying which record is missing", () => {
    const c = chooseConfig(input({ profile: profile({ vault: null }) }));
    expect(c.topicId?.source).toBe("ens");
    expect(c.vault).toMatchObject({ value: SITE_VAULT, source: "site" });
    expect(sourceLabel(c.vault)).toBe("from site config (the name has no agent-vault record)");
  });

  it("an unresolved name uses site config for everything, labelled", () => {
    const c = chooseConfig(input({ profile: profile({ resolver: null }) }));
    expect(c.ensNote).toBe("ENS name not resolved");
    expect(c.key).toMatchObject({ source: "site", value: sitePk });
    expect(sourceLabel(c.topicId)).toBe("from site config (ENS name not resolved)");
    expect(c.vault?.source).toBe("site");
    expect(c.agentAddress).toBeNull();
  });

  it("a failed lookup says so", () => {
    const c = chooseConfig(input({ profile: null, lookupError: "timeout" }));
    expect(c.ensNote).toBe("ENS lookup failed: timeout");
    expect(c.topicId?.note).toBe("ENS lookup failed: timeout");
  });

  it("no env fallback: the value is simply missing", () => {
    const c = chooseConfig(
      input({ profile: profile({ vault: null }), env: { topicId: null, vault: null } }),
    );
    expect(c.vault).toBeNull();
    expect(sourceLabel(c.vault)).toBe("not available");
  });

  it("a malformed agent-log falls back with the reason", () => {
    const p = profile();
    const c = chooseConfig(
      input({ profile: { ...p, texts: { ...p.texts, "agent-log": "nonsense" } } }),
    );
    expect(c.topicId).toMatchObject({
      source: "site",
      note: 'agent-log "nonsense" is not a log pointer',
    });
  });
});
