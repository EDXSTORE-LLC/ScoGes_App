import { describe, expect, it } from "vitest";
import { eligibleFees, feeScopes, type FeeRule } from "./eligibility";
import { feeAmountText, parseFeeAmount, roundHalfUp } from "./money";
import { billingText } from "./messages";
import { hasPermission } from "@/modules/identity/permissions";

const config = {
  yearId: "academic-year",
  billingDate: "2027-02-01",
  termId: "term-two",
  targets: {
    student: "s",
    class: "c",
    category: "b",
    level: "l",
    program: "p",
  },
  optionalFeeIds: new Set<string>(),
};
const rule = (changes: Partial<FeeRule> = {}): FeeRule => ({
  id: "version-1",
  feeId: "tuition",
  yearId: config.yearId,
  scope: "year",
  targetId: config.yearId,
  startsOn: "2027-01-01",
  endsOn: "2027-06-30",
  mandatory: true,
  cadence: "once",
  ...changes,
});

describe("fee configuration", () => {
  it("resolves each approved precedence level independently of input order", () => {
    const rules = feeScopes.map((scope) =>
      rule({
        id: scope,
        scope,
        targetId: scope === "year" ? config.yearId : config.targets[scope],
      }),
    );
    for (let index = 0; index < rules.length; index++) {
      expect(
        eligibleFees(rules.slice(index).reverse(), config)[0]?.rule.id,
      ).toBe(feeScopes[index]);
    }
  });

  it("rejects an equal-priority ambiguity", () => {
    expect(() =>
      eligibleFees([rule(), rule({ id: "collision" })], config),
    ).toThrow("Ambiguous fee applicability");
  });

  it("uses the version effective on the explicit billing date", () => {
    const old = rule({ endsOn: "2027-01-31" });
    const current = rule({ id: "version-2", startsOn: "2027-02-01" });
    expect(
      eligibleFees([old, current], { ...config, billingDate: "2027-01-31" })[0]
        ?.rule.id,
    ).toBe(old.id);
    expect(eligibleFees([old, current], config)[0]?.rule.id).toBe(current.id);
    expect(
      eligibleFees([old, current], { ...config, yearId: "other" }),
    ).toEqual([]);
  });

  it("includes mandatory charges, requires optional selection and uses distinct occurrences", () => {
    const once = rule();
    const perTerm = rule({
      id: "bus-rule",
      feeId: "bus",
      mandatory: false,
      cadence: "term",
    });
    expect(eligibleFees([once, perTerm], config)).toEqual([
      { rule: once, occurrence: "year:academic-year" },
    ]);
    const selected = { ...config, optionalFeeIds: new Set(["bus"]) };
    expect(eligibleFees([perTerm], selected)).toEqual([
      { rule: perTerm, occurrence: "term:term-two" },
    ]);
    expect(eligibleFees([perTerm], { ...selected, termId: undefined })).toEqual(
      [],
    );
  });

  it("preserves exact minor units and rejects excess precision", () => {
    expect(parseFeeAmount("13000", "XOF")).toBe(13000n);
    expect(parseFeeAmount("13000.00", "XOF")).toBeNull();
    expect(parseFeeAmount("0,19", "EUR")).toBe(19n);
    expect(parseFeeAmount("9007199254740.99", "USD")).toBe(900719925474099n);
    expect(parseFeeAmount("1.005", "USD")).toBeNull();
    expect(parseFeeAmount("-1", "USD")).toBeNull();
    expect(feeAmountText("19", "EUR", "fr")).toBe("0,19");
    expect(feeAmountText("19", "EUR", "en")).toBe("0.19");
    expect(roundHalfUp(125n, 10n)).toBe(13n);
    expect(roundHalfUp(124n, 10n)).toBe(12n);
    expect(roundHalfUp(90071992547409935n, 10n)).toBe(9007199254740994n);
  });

  it("uses explicit admin permissions and localized safe validation", () => {
    expect(hasPermission(["tenant_admin"], "fees.manage")).toBe(true);
    for (const role of [
      "registrar",
      "cashier",
      "finance_manager",
      "auditor",
    ] as const) {
      expect(hasPermission([role], "fees.manage")).toBe(false);
      expect(hasPermission([role], "fees.read")).toBe(false);
    }
    expect(billingText("fr", "invalid")).toMatch(/Vérifiez/);
    expect(billingText("en", "invalid")).toMatch(/Check/);
  });
});
