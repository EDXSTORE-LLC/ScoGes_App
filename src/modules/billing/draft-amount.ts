import { feeAmountText, maxFeeMinor } from "./money";

export function parseDraftPercentage(input: string): bigint | null {
  const match = /^(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(input.trim());
  if (!match) return null;
  const basisPoints = BigInt(match[1] + (match[2] ?? "").padEnd(2, "0"));
  return basisPoints <= 10_000n ? basisPoints : null;
}

export function draftPercentageText(value: string, locale: "fr" | "en") {
  return feeAmountText(value, "USD", locale);
}

export function isDraftLineMinor(value: string): boolean {
  return /^(0|[1-9]\d{0,14})$/.test(value) && BigInt(value) <= maxFeeMinor;
}
