import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CookieMethodsServer } from "@supabase/ssr";
import { cookieWriteDiagnostics } from "./cookie-diagnostics";
const { createClient, store } = vi.hoisted(() => ({
  createClient: vi.fn(),
  store: { getAll: vi.fn(() => []), set: vi.fn() },
}));
vi.mock("@supabase/ssr", () => ({ createServerClient: createClient }));
vi.mock("next/headers", () => ({ cookies: async () => store }));
vi.mock("./config", () => ({
  getSupabaseBrowserConfig: () => ({
    url: "https://project.example",
    key: "public-test",
  }),
}));
import { createSupabaseServerClient } from "./server";
beforeEach(() => {
  vi.clearAllMocks();
  store.set.mockReset();
  vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

it.each([false, true])(
  "preserves write behavior and catches without logging exceptions (throw=%s)",
  async (throwing) => {
    if (throwing)
      store.set.mockImplementationOnce(() => {
        throw new Error("private-exception-token-canary");
      });
    const observer = cookieWriteDiagnostics(
      "correlation",
      "https://project.example",
    );
    await createSupabaseServerClient(observer);
    const methods = createClient.mock.calls[0][2]
      .cookies as CookieMethodsServer;
    const writes = [
      "sb-project-auth-token-code-verifier",
      "sb-project-auth-token-flow-abcdefgh-code-verifier",
    ].map((name) => ({
      name,
      value: "private-verifier-canary",
      options: { path: "/" },
    }));
    expect(() =>
      methods.setAll!(writes, { Pragma: "private-header-canary" }),
    ).not.toThrow();
    expect(store.set).toHaveBeenCalledTimes(throwing ? 1 : 2);
    expect(observer.snapshot()).toMatchObject({
      setAllInvoked: true,
      expectedVerifierCookieCount: 2,
      verifierWriteAttempted: true,
      verifierWriteSucceeded: !throwing,
      successfulVerifierCookieCount: throwing ? 0 : 2,
    });
    const output = JSON.stringify(vi.mocked(console.info).mock.calls);
    expect(output).toContain(
      throwing ? "cookie_write_failed" : "cookie_write_success",
    );
    expect(output).not.toContain("private-");
  },
);
