import { afterEach, expect, it, vi } from "vitest";
import { createServerClient } from "@supabase/ssr";
import {
  cookieClassification,
  cookiePresence,
  cookieWriteDiagnostics,
  reportCookieDiagnostic,
} from "./cookie-diagnostics";

afterEach(() => vi.restoreAllMocks());
const prefix = "sb-project-auth-token";

it("classifies only this project's verifier names and excludes its index/session", () => {
  expect(
    cookiePresence(
      [
        `${prefix}-code-verifier.0`,
        `${prefix}-flow-abcdefgh-code-verifier`,
        `${prefix}-flows-code-verifier`,
        prefix,
        "sb-other-auth-token-code-verifier",
      ],
      "https://project.example",
    ),
  ).toEqual({
    verifierPresent: true,
    legacyVerifierPresent: true,
    flowVerifierPresent: true,
    verifierCookieCount: 2,
  });
  expect(
    cookieClassification(
      `${prefix}-flows-code-verifier`,
      "https://project.example",
    ),
  ).toBe("flow_index");
  expect(
    cookiePresence([`${prefix}-code-verifier`], "invalid").verifierPresent,
  ).toBe(false);
});

it("observes real installed SDK verifier writes before its mocked recovery request without logging secrets", async () => {
  const log = vi.spyOn(console, "info").mockImplementation(() => {});
  const observer = cookieWriteDiagnostics("safe-id", "https://project.example");
  const names: string[] = [];
  const fetch = vi.fn(async () => {
    expect(observer.snapshot()).toMatchObject({
      setAllInvoked: true,
      verifierWriteAttempted: true,
      verifierWriteSucceeded: true,
      expectedVerifierCookieCount: 2,
      successfulVerifierCookieCount: 2,
    });
    return new Response("{}", { status: 200 });
  });
  const client = createServerClient(
    "https://project.example",
    "private-key-canary",
    {
      global: { fetch },
      cookies: {
        getAll: () => [],
        setAll(cookies, headers) {
          observer.invoked(
            cookies.map(({ name }) => name),
            headers,
          );
          cookies.forEach(({ name, options }) => {
            names.push(name);
            observer.write(name, options, true);
          });
        },
      },
    },
  );
  const result = await client.auth.resetPasswordForEmail(
    "private-email-canary@example.invalid",
  );
  expect(result.error).toBeNull();
  expect(fetch).toHaveBeenCalledOnce();
  expect(names).toHaveLength(3);
  const events = log.mock.calls.map(([line]) => JSON.parse(line as string));
  expect(events.filter((e) => e.event === "auth.cookies.write")).toHaveLength(
    3,
  );
  expect(events.find((e) => e.event === "auth.cookies.write")).toMatchObject({
    path: "root",
    sameSite: "lax",
    secure: false,
    httpOnly: false,
    domainPresent: false,
    maxAgePresent: true,
    maxAgeClass: "persistent",
  });
  expect(JSON.stringify(events)).not.toMatch(
    /private-|sb-project|code-verifier/,
  );
});

it("reports safe header presence, partial failures and redacted option classes", () => {
  const log = vi.spyOn(console, "info").mockImplementation(() => {});
  const observer = cookieWriteDiagnostics("safe-id", "https://project.example");
  const name = `${prefix}-code-verifier`;
  observer.invoked([name, `${prefix}-flow-abcdefgh-code-verifier`], {
    "Cache-Control": "private-canary",
    Expires: "private-canary",
    Pragma: "private-canary",
  });
  observer.write(
    name,
    {
      path: "/private-canary",
      domain: "private-canary",
      maxAge: 0,
      secure: true,
      httpOnly: true,
    },
    false,
  );
  expect(observer.snapshot()).toMatchObject({
    verifierWriteAttempted: true,
    verifierWriteSucceeded: false,
  });
  expect(JSON.parse(log.mock.calls[0][0] as string)).toMatchObject({
    headersPresent: true,
    cacheControlPresent: true,
    expiresPresent: true,
    pragmaPresent: true,
  });
  expect(JSON.parse(log.mock.calls[1][0] as string)).toMatchObject({
    category: "cookie_write_failed",
    path: "other",
    domainPresent: true,
    maxAgeClass: "delete",
  });
  expect(JSON.stringify(log.mock.calls)).not.toContain("private-canary");
  log.mockImplementation(() => {
    throw new Error("private-sink-error");
  });
  expect(() =>
    reportCookieDiagnostic("id", {
      event: "auth.proxy.verifier_before",
      observation: cookiePresence([]),
    }),
  ).not.toThrow();
});
