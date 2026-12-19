// Keep amounts as bigint until crossing a JSON boundary.
export const feeCurrencies = { XOF: 0, USD: 2, EUR: 2 } as const;
export type FeeCurrency = keyof typeof feeCurrencies;
export const maxFeeMinor = 999_999_999_999_999n;

export function parseFeeAmount(
  input: string,
  currency: FeeCurrency,
): bigint | null {
  const match = /^(\d{1,15})(?:[.,](\d{1,2}))?$/.exec(input.trim());
  const precision = feeCurrencies[currency];
  if (!match || (match[2]?.length ?? 0) > precision) return null;
  const minor = BigInt(match[1] + (match[2] ?? "").padEnd(precision, "0"));
  return minor <= maxFeeMinor ? minor : null;
}

export function feeAmountText(
  minor: string,
  currency: FeeCurrency,
  locale: "fr" | "en",
) {
  const precision = feeCurrencies[currency];
  const digits = minor.padStart(precision + 1, "0");
  const separator = locale === "fr" ? "," : ".";
  return precision === 0
    ? digits
    : digits.slice(0, -precision) + separator + digits.slice(-precision);
}

export function roundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (numerator < 0n || denominator <= 0n)
    throw new RangeError("Invalid fee ratio");
  return (numerator * 2n + denominator) / (denominator * 2n);
}
