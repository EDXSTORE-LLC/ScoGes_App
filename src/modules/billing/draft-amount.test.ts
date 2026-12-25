import { describe, expect, it } from "vitest";
import {
  draftPercentageText,
  isDraftLineMinor,
  parseDraftPercentage,
} from "./draft-amount";
import { calculateDraftLine, sumDraftAmounts } from "./draft-money";
import { feeAmountText, maxFeeMinor } from "./money";

describe("draft monetary boundaries", () => {
  it("round-trips FR and EN percentages as basis points and rounds half up", () => {
    for (const [locale, input] of [
      ["fr", "50,00"],
      ["en", "50.00"],
    ] as const) {
      const value = parseDraftPercentage(input);
      expect(value).toBe(5000n);
      expect(draftPercentageText(value!.toString(), locale)).toBe(input);
      expect(
        calculateDraftLine(101n, {
          kind: "percent",
          value: value!,
          reason: "Test",
        }).reductionMinor,
      ).toBe(51n);
    }
    expect(parseDraftPercentage("100,01")).toBeNull();
    expect(parseDraftPercentage("0.001")).toBeNull();
    expect(parseDraftPercentage("100")).toBe(10_000n);
  });

  it("preserves near-limit strings and formats totals above the safe integer bound", () => {
    expect(isDraftLineMinor(maxFeeMinor.toString())).toBe(true);
    expect(isDraftLineMinor((maxFeeMinor + 1n).toString())).toBe(false);
    const lines = Array.from({ length: 10 }, () => ({
      amountMinor: maxFeeMinor,
      currency: "USD",
      minorUnitScale: 2,
    }));
    const total = sumDraftAmounts("USD", 2, lines);
    expect(total).toBeGreaterThan(BigInt(Number.MAX_SAFE_INTEGER));
    expect(feeAmountText(total.toString(), "USD", "fr")).toBe(
      "99999999999999,90",
    );
    expect(feeAmountText(total.toString(), "USD", "en")).toBe(
      "99999999999999.90",
    );
  });
});
