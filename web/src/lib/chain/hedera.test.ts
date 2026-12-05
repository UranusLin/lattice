import { describe, expect, it } from "vitest";
import {
  addressToEntityId,
  entityIdToAddress,
  formatUnitsStr,
  tinybarsToWei,
  toAddress,
  weiToTinybars,
} from "./hedera";
import { addresses } from "./addresses";

describe("units", () => {
  it("tinybars ↔ weibars is ×10^10", () => {
    expect(tinybarsToWei(1n)).toBe(10_000_000_000n);
    expect(tinybarsToWei(100_000_000n)).toBe(10n ** 18n); // 1 HBAR
    expect(weiToTinybars(10n ** 18n)).toBe(100_000_000n);
    expect(weiToTinybars(19_999_999_999n)).toBe(1n); // truncates dust
  });

  it("formats fixed-point strings", () => {
    expect(formatUnitsStr(4_461_633n, 8)).toBe("0.04461633");
    expect(formatUnitsStr(19_622_253n, 6)).toBe("19.622253");
    expect(formatUnitsStr(100_000_000n, 8)).toBe("1");
    expect(formatUnitsStr(-150n, 2)).toBe("-1.5");
  });
});

describe("ids", () => {
  it("maps 0.0.x to long-zero addresses and back", () => {
    expect(entityIdToAddress("0.0.5449").toLowerCase()).toBe(
      "0x0000000000000000000000000000000000001549",
    );
    expect(entityIdToAddress("0.0.15058").toLowerCase()).toBe(
      "0x0000000000000000000000000000000000003ad2",
    );
    expect(addressToEntityId("0x0000000000000000000000000000000000159398")).toBe("0.0.1414040");
    expect(addressToEntityId("0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a")).toBeNull();
    expect(toAddress("0.0.1390002").toLowerCase()).toBe(
      "0x00000000000000000000000000000000001535b2",
    );
    expect(() => entityIdToAddress("5449")).toThrow();
  });

  it("default addresses match the documented ids", () => {
    const a = addresses();
    expect(addressToEntityId(a.swapRouter)).toBe("0.0.1414040");
    expect(addressToEntityId(a.quoterV2)).toBe("0.0.1390002");
    expect(addressToEntityId(a.whbar)).toBe("0.0.15058");
    expect(addressToEntityId(a.usdc)).toBe("0.0.5449");
  });
});
