import { describe, expect, it, vi } from "vitest";
import {
  diagnosticId,
  reportAuthDiagnostic,
  requestObservation,
  verifierObservation,
} from "./auth-diagnostics";

describe("secret-safe auth diagnostics", () => {
  it("classifies headers without retaining raw request data", () => {
    const observation = requestObservation(
      new Headers({
        origin: "https://app.example",
        referer: "https://app.example/private-recovery-url?token=secret",
        "user-agent": "Mozilla private-agent",
        "next-action": "private-action-id",
        cookie: "private-cookie",
        authorization: "private-credential",
        "sec-fetch-mode": "navigate",
        "sec-fetch-site": "same-origin",
      }),
      "https://app.example",
    );
    expect(observation).toEqual({
      source: "browser",
      originMatches: true,
      refererMatches: true,
      serverActionSubmission: true,
      fetchNavigate: true,
      fetchSameOrigin: true,
    });
    expect(JSON.stringify(observation)).not.toContain("private");
    expect(
      requestObservation(new Headers({ origin: "not a URL" }), "not a URL")
        .originMatches,
    ).toBe(false);
  });
  it.each([
    ["node", "server_fetch"],
    ["Proofpoint", "scanner_known"],
    ["unrecognized", "unknown"],
  ])("maps %s to a fixed source category", (agent, source) => {
    expect(
      requestObservation(
        new Headers({ "user-agent": agent }),
        "https://app.example",
      ).source,
    ).toBe(source);
  });
  it("observes only expected cookie names, without values or verifier hashes", () => {
    const names = [
      "unrelated-code-verifier",
      "sb-project-auth-token-code-verifier.0",
      "sb-project-auth-token-flow-abcdefgh-code-verifier",
    ];
    const before = [...names];
    const observation = verifierObservation(
      names,
      "https://project.supabase.co",
      "private-code",
      "private-flow",
    );
    expect(observation).toEqual({
      codePresent: true,
      flowIdPresent: true,
      legacyVerifierPresent: true,
      flowVerifierPresent: true,
      verifierPresent: true,
    });
    expect(names).toEqual(before);
    const logger = vi.spyOn(console, "info").mockImplementation(() => {});
    const id = diagnosticId();
    expect(id).toMatch(/^[a-f0-9-]{36}$/);
    expect(diagnosticId()).not.toBe(id);
    reportAuthDiagnostic(id, {
      event: "auth.callback.exchange_start",
      observation,
    });
    const output = JSON.stringify(logger.mock.calls);
    for (const sentinel of [...names, "private-code", "private-flow"])
      expect(output).not.toContain(sentinel);
  });
  it("represents absent/configuration-invalid cookie state conservatively", () => {
    expect(
      verifierObservation(["unrelated-code-verifier"], "invalid", null, null),
    ).toEqual({
      codePresent: false,
      flowIdPresent: false,
      legacyVerifierPresent: false,
      flowVerifierPresent: false,
      verifierPresent: false,
    });
  });
  it("does not allow a logging failure to alter auth results", () => {
    vi.spyOn(console, "info").mockImplementation(() => {
      throw new Error("logger unavailable");
    });
    expect(() =>
      reportAuthDiagnostic(diagnosticId(), {
        event: "auth.recovery.request.supabase_start",
      }),
    ).not.toThrow();
  });
});
