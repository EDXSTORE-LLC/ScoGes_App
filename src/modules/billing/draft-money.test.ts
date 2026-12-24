import { describe, expect, it } from "vitest";
import { calculateDraftLine, sumDraftAmounts } from "./draft-money";

describe("draft line calculations", () => {
  it("rounds a percentage reduction half up in minor units", () => {
    expect(
      calculateDraftLine(101n, {
        kind: "percent",
        value: 5000n,
        reason: "Scholarship",
      }).netMinor,
    ).toBe(50n);
  });

  it("caps a fixed reduction at the charge", () => {
    expect(
      calculateDraftLine(100n, { kind: "fixed", value: 200n, reason: "Waiver" })
        .netMinor,
    ).toBe(0n);
  });

  it("adds a manual penalty and keeps the reason", () => {
    expect(
      calculateDraftLine(100n, {
        kind: "penalty",
        value: 25n,
        reason: "  Manual review  ",
      }),
    ).toMatchObject({ netMinor: 125n, reason: "Manual review" });
  });

  it("rejects missing reasons and out-of-range percentages", () => {
    expect(() =>
      calculateDraftLine(100n, { kind: "fixed", value: 1n, reason: " " }),
    ).toThrow(RangeError);
    expect(() =>
      calculateDraftLine(100n, {
        kind: "percent",
        value: 10001n,
        reason: "Waiver",
      }),
    ).toThrow(RangeError);
  });
});

describe("draft snapshot totals", () => {
  const usd = { currency: "USD", minorUnitScale: 2, amountMinor: 101n };

  it("sums exact minor units with matching snapshots", () => {
    expect(sumDraftAmounts("USD", 2, [usd, usd])).toBe(202n);
  });

  it("rejects a currency or precision mismatch", () => {
    expect(() => sumDraftAmounts("EUR", 2, [usd])).toThrow(RangeError);
    expect(() => sumDraftAmounts("USD", 3, [usd])).toThrow(RangeError);
  });
});
