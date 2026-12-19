export const feeScopes = [
  "student",
  "class",
  "category",
  "level",
  "program",
  "year",
] as const;
export type FeeScope = (typeof feeScopes)[number];
export const feeCadences = ["once", "term"] as const;

export type FeeRule = {
  id: string;
  feeId: string;
  yearId: string;
  scope: FeeScope;
  targetId: string;
  startsOn: string;
  endsOn: string;
  mandatory: boolean;
  cadence: (typeof feeCadences)[number];
};

type Eligibility = {
  yearId: string;
  billingDate: string;
  termId?: string;
  targets: Partial<Record<Exclude<FeeScope, "year">, string>>;
  optionalFeeIds: ReadonlySet<string>;
};

export function eligibleFees(rules: readonly FeeRule[], context: Eligibility) {
  const selected = new Map<string, FeeRule>();
  const matchedScopes = new Map<string, Set<FeeScope>>();
  for (const rule of rules) {
    if (
      rule.yearId !== context.yearId ||
      rule.startsOn > context.billingDate ||
      rule.endsOn < context.billingDate ||
      (rule.scope !== "year" && context.targets[rule.scope] !== rule.targetId)
    )
      continue;
    const scopes = matchedScopes.get(rule.feeId) ?? new Set<FeeScope>();
    if (scopes.has(rule.scope)) throw new Error("Ambiguous fee applicability");
    scopes.add(rule.scope);
    matchedScopes.set(rule.feeId, scopes);
    const previous = selected.get(rule.feeId);
    if (
      !previous ||
      feeScopes.indexOf(rule.scope) < feeScopes.indexOf(previous.scope)
    ) {
      selected.set(rule.feeId, rule);
    }
  }
  return [...selected.values()].flatMap((rule) => {
    if (!rule.mandatory && !context.optionalFeeIds.has(rule.feeId)) return [];
    if (rule.cadence === "term" && !context.termId) return [];
    return [
      {
        rule,
        occurrence:
          rule.cadence === "term"
            ? `term:${context.termId}`
            : `year:${context.yearId}`,
      },
    ];
  });
}
