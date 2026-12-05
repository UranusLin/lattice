import { describe, expect, it } from "vitest";
import { ownerGate, type GateInput } from "./gates";

const OWNER = "0x120DCB368F6EFED49f13009E0B7B609A6b11Ce91";
const ready: GateInput = {
  wallet: "connected",
  account: OWNER.toLowerCase(),
  onHedera: true,
  owner: OWNER,
  needsPq: true,
  keyStored: true,
  keyUnlocked: true,
  keyMatch: "match",
};

describe("ownerGate", () => {
  it("passes when every requirement is met (address case ignored)", () => {
    expect(ownerGate(ready)).toBeNull();
  });
  it("reports the first missing piece in order", () => {
    expect(ownerGate({ ...ready, wallet: "no-wallet" })).toMatch(/Install/);
    expect(ownerGate({ ...ready, wallet: "disconnected" })).toMatch(/Connect/);
    expect(ownerGate({ ...ready, onHedera: false })).toMatch(/Switch/);
    expect(ownerGate({ ...ready, account: "0x0000000000000000000000000000000000000001" })).toMatch(
      /not the vault owner/,
    );
    expect(ownerGate({ ...ready, keyStored: false, keyUnlocked: false })).toMatch(
      /Import or generate/,
    );
    expect(ownerGate({ ...ready, keyUnlocked: false })).toMatch(/Unlock/);
    expect(ownerGate({ ...ready, keyMatch: "mismatch" })).toMatch(/does not control/);
    expect(ownerGate({ ...ready, keyMatch: "computing" })).toMatch(/Checking/);
  });
  it("wallet-only actions skip the key checks", () => {
    expect(
      ownerGate({
        ...ready,
        needsPq: false,
        keyStored: false,
        keyUnlocked: false,
        keyMatch: "unknown",
      }),
    ).toBeNull();
  });
});
