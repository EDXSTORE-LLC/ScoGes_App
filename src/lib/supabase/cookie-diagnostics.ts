// Diagnostic output is deliberately constructed from names/options only. Never
// pass cookies, headers, provider errors or their values to the logger.
export function cookieClassification(name: string, backendUrl?: string) {
  let prefix: string;
  try {
    if (!backendUrl) return "other";
    prefix = `sb-${new URL(backendUrl).hostname.split(".")[0]}-auth-token`;
  } catch {
    return "other";
  }
  const key = name.replace(/\.\d+$/, "");
  if (key === `${prefix}-code-verifier`) return "legacy_verifier";
  if (key === `${prefix}-flows-code-verifier`) return "flow_index";
  if (
    key.startsWith(`${prefix}-flow-`) &&
    /^[A-Za-z0-9_-]{8,64}-code-verifier$/.test(
      key.slice(`${prefix}-flow-`.length),
    )
  )
    return "flow_verifier";
  if (key === prefix) return "session";
  return "other";
}

export function cookiePresence(names: readonly string[], backendUrl?: string) {
  const kinds = names.map((name) => cookieClassification(name, backendUrl));
  const legacyVerifierPresent = kinds.includes("legacy_verifier");
  const flowVerifierPresent = kinds.includes("flow_verifier");
  return {
    verifierPresent: legacyVerifierPresent || flowVerifierPresent,
    legacyVerifierPresent,
    flowVerifierPresent,
    verifierCookieCount: kinds.filter(isVerifier).length,
  };
}

function isVerifier(kind: string) {
  return kind === "legacy_verifier" || kind === "flow_verifier";
}

type CookieOptions = {
  path?: string;
  sameSite?: boolean | "lax" | "strict" | "none";
  secure?: boolean;
  httpOnly?: boolean;
  domain?: string;
  maxAge?: number;
};
type Classification = ReturnType<typeof cookieClassification>;
type Presence = ReturnType<typeof cookiePresence>;
type Summary = {
  setAllInvoked: boolean;
  verifierWriteAttempted: boolean;
  verifierWriteSucceeded: boolean;
  expectedVerifierCookieCount: number;
  successfulVerifierCookieCount: number;
};
type Event =
  | {
      event: "auth.cookies.set_all";
      cookieCount: number;
      classifications: Classification[];
      verifierIncluded: boolean;
      headersPresent: boolean;
      cacheControlPresent: boolean;
      expiresPresent: boolean;
      pragmaPresent: boolean;
    }
  | {
      event: "auth.cookies.write";
      category: "cookie_write_success" | "cookie_write_failed";
      classification: Classification;
      verifierRelated: boolean;
      path: "root" | "other" | "unspecified";
      sameSite: "lax" | "strict" | "none" | "unspecified";
      secure: boolean;
      httpOnly: boolean;
      domainPresent: boolean;
      maxAgePresent: boolean;
      maxAgeClass: "delete" | "persistent" | "unspecified";
    }
  | { event: "auth.recovery.cookie_completion"; observation: Summary }
  | {
      event:
        | "auth.recovery.browser_cookie_observation"
        | "auth.proxy.verifier_before"
        | "auth.proxy.verifier_after";
      observation: Presence;
    }
  | {
      event: "auth.proxy.cookie_mutation";
      classification: Classification;
      operation: "set" | "delete";
      verifierRelated: boolean;
    };

export function reportCookieDiagnostic(id: string, event: Event) {
  try {
    console.info(
      JSON.stringify({
        diagnosticId: id,
        timestamp: new Date().toISOString(),
        ...event,
      }),
    );
  } catch {
    // Diagnostic sink failures must not change authentication behavior.
  }
}

export function cookieWriteDiagnostics(id: string, backendUrl?: string) {
  const summary: Summary = {
    setAllInvoked: false,
    verifierWriteAttempted: false,
    verifierWriteSucceeded: false,
    expectedVerifierCookieCount: 0,
    successfulVerifierCookieCount: 0,
  };
  return {
    invoked(names: readonly string[], headers?: Record<string, string>) {
      summary.setAllInvoked = true;
      const classifications = names.map((name) =>
        cookieClassification(name, backendUrl),
      );
      const expected = classifications.filter(isVerifier).length;
      summary.expectedVerifierCookieCount += expected;
      const headerNames = Object.keys(headers ?? {}).map((name) =>
        name.toLowerCase(),
      );
      reportCookieDiagnostic(id, {
        event: "auth.cookies.set_all",
        cookieCount: names.length,
        classifications,
        verifierIncluded: expected > 0,
        headersPresent: headers !== undefined,
        cacheControlPresent: headerNames.includes("cache-control"),
        expiresPresent: headerNames.includes("expires"),
        pragmaPresent: headerNames.includes("pragma"),
      });
    },
    write(name: string, options: CookieOptions, success: boolean) {
      const classification = cookieClassification(name, backendUrl);
      const verifierRelated = isVerifier(classification);
      if (verifierRelated) {
        summary.verifierWriteAttempted = true;
        if (success) summary.successfulVerifierCookieCount++;
        summary.verifierWriteSucceeded =
          summary.successfulVerifierCookieCount > 0;
      }
      reportCookieDiagnostic(id, {
        event: "auth.cookies.write",
        category: success ? "cookie_write_success" : "cookie_write_failed",
        classification,
        verifierRelated,
        path:
          options.path === "/"
            ? "root"
            : options.path === undefined
              ? "unspecified"
              : "other",
        sameSite:
          options.sameSite === true
            ? "strict"
            : typeof options.sameSite === "string"
              ? options.sameSite
              : "unspecified",
        secure: options.secure === true,
        httpOnly: options.httpOnly === true,
        domainPresent: options.domain !== undefined,
        maxAgePresent: options.maxAge !== undefined,
        maxAgeClass:
          options.maxAge === undefined
            ? "unspecified"
            : options.maxAge <= 0
              ? "delete"
              : "persistent",
      });
    },
    snapshot: (): Summary => ({
      ...summary,
      verifierWriteSucceeded:
        summary.expectedVerifierCookieCount > 0 &&
        summary.expectedVerifierCookieCount ===
          summary.successfulVerifierCookieCount,
    }),
  };
}

export type CookieWriteDiagnostics = ReturnType<typeof cookieWriteDiagnostics>;
