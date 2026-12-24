import { maxFeeMinor, roundHalfUp } from "./money";

type Adjustment = {
  kind: "fixed" | "percent" | "penalty";
  value: bigint;
  reason: string;
};

export function calculateDraftLine(baseMinor: bigint, adjustment?: Adjustment) {
  if (baseMinor < 0n || baseMinor > maxFeeMinor)
    throw new RangeError("Invalid draft charge");
  if (!adjustment)
    return {
      baseMinor,
      reductionMinor: 0n,
      penaltyMinor: 0n,
      netMinor: baseMinor,
      reason: null,
    };

  const reason = adjustment.reason.trim();
  const { kind, value } = adjustment;
  if (
    !reason ||
    reason.length > 500 ||
    value <= 0n ||
    value > maxFeeMinor ||
    (kind === "percent" && value > 10000n)
  )
    throw new RangeError("Invalid draft adjustment");

  const requestedReduction =
    kind === "percent"
      ? roundHalfUp(baseMinor * value, 10000n)
      : kind === "fixed"
        ? value
        : 0n;
  const reductionMinor =
    requestedReduction > baseMinor ? baseMinor : requestedReduction;
  const penaltyMinor = kind === "penalty" ? value : 0n;
  const netMinor = baseMinor - reductionMinor + penaltyMinor;
  if (netMinor > maxFeeMinor)
    throw new RangeError("Draft line exceeds the monetary limit");

  return { baseMinor, reductionMinor, penaltyMinor, netMinor, reason };
}

export type DraftMoneySnapshot = Readonly<{
  currency: string;
  minorUnitScale: number;
  amountMinor: bigint;
}>;

export function sumDraftAmounts(
  currency: string,
  minorUnitScale: number,
  lines: readonly DraftMoneySnapshot[],
): bigint {
  let total = 0n;
  for (const line of lines) {
    if (line.currency !== currency || line.minorUnitScale !== minorUnitScale)
      throw new RangeError("Draft currency or minor-unit scale mismatch");
    if (line.amountMinor < 0n) throw new RangeError("Invalid draft amount");
    total += line.amountMinor;
  }
  return total;
}
