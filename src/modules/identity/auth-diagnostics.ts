import { randomUUID } from "node:crypto";

type RequestHeaders = { get(name: string): string | null };
type Source = "browser" | "server_fetch" | "scanner_known" | "unknown";
export type ExchangeCategory =
  | "missing_verifier"
  | "verifier_mismatch"
  | "expired_flow"
  | "missing_or_consumed_flow"
  | "exchange_failed";

export function exchangeCategory(code: string | undefined): ExchangeCategory {
  switch (code) {
    case "pkce_code_verifier_not_found":
      return "missing_verifier";
    case "bad_code_verifier":
      return "verifier_mismatch";
    case "flow_state_expired":
      return "expired_flow";
    case "flow_state_not_found":
      return "missing_or_consumed_flow";
    default:
      return "exchange_failed";
  }
}

function originMatches(value: string | null, expected: string): boolean {
  try {
    return value !== null && new URL(value).origin === new URL(expected).origin;
  } catch {
    return false;
  }
}

export function requestObservation(headers: RequestHeaders, expected: string) {
  const agent = headers.get("user-agent") ?? "";
  const source: Source = /bot|scanner|proofpoint|safelink/i.test(agent)
    ? "scanner_known"
    : /node|undici/i.test(agent)
      ? "server_fetch"
      : /mozilla|chrome|safari|firefox/i.test(agent)
        ? "browser"
        : "unknown";
  return {
    source,
    originMatches: originMatches(headers.get("origin"), expected),
    refererMatches: originMatches(headers.get("referer"), expected),
    serverActionSubmission: Boolean(headers.get("next-action")),
    fetchNavigate: headers.get("sec-fetch-mode") === "navigate",
    fetchSameOrigin: headers.get("sec-fetch-site") === "same-origin",
  };
}

export function verifierObservation(
  cookieNames: readonly string[],
  backendUrl: string | undefined,
  code: string | null,
  flowId: string | null,
) {
  let prefix: string | null = null;
  try {
    if (backendUrl)
      prefix = `sb-${new URL(backendUrl).hostname.split(".")[0]}-auth-token`;
  } catch {
    /* Unavailable configuration is represented by false observations. */
  }
  const legacyVerifierPresent =
    prefix !== null &&
    cookieNames.some(
      (name) =>
        name === `${prefix}-code-verifier` ||
        (name.startsWith(`${prefix}-code-verifier.`) &&
          /^\d+$/.test(name.slice(`${prefix}-code-verifier.`.length))),
    );
  const flowVerifierPresent =
    prefix !== null &&
    cookieNames.some(
      (name) =>
        name.startsWith(`${prefix}-flow-`) &&
        /-code-verifier(?:\.\d+)?$/.test(name),
    );
  return {
    codePresent: Boolean(code),
    flowIdPresent: Boolean(flowId),
    legacyVerifierPresent,
    flowVerifierPresent,
    verifierPresent: legacyVerifierPresent || flowVerifierPresent,
  };
}

type Observation = ReturnType<typeof verifierObservation>;
type Event =
  | {
      event: "auth.recovery.request.entered";
      observation: ReturnType<typeof requestObservation>;
    }
  | { event: "auth.recovery.request.supabase_start" }
  | {
      event: "auth.recovery.request.supabase_result";
      success: boolean;
      category:
        "none" | "rate_limited" | "provider_rejected" | "unexpected_failure";
      elapsedMs: number;
    }
  | {
      event: "auth.callback.exchange_start" | "auth.callback.exchange_success";
      observation: Observation;
    }
  | {
      event: "auth.callback.exchange_failed";
      category: ExchangeCategory;
      observation: Observation;
    };

export function diagnosticId() {
  return randomUUID();
}

export function reportAuthDiagnostic(id: string, event: Event) {
  // All callers supply fixed field shapes; never pass a provider/request object.
  try {
    console.info(
      JSON.stringify({
        diagnosticId: id,
        timestamp: new Date().toISOString(),
        ...event,
      }),
    );
  } catch {
    /* Observability must not change authentication outcomes. */
  }
}
