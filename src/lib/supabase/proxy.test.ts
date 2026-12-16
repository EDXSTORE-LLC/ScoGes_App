import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const { getUser, createClient } = vi.hoisted(() => ({
  getUser: vi.fn(),
  createClient: vi.fn(),
}));
vi.mock("@supabase/ssr", () => ({ createServerClient: createClient }));
vi.mock("@/lib/supabase/config", () => ({
  getSupabaseBrowserConfig: () => ({
    url: "https://project.example",
    key: "public-test-key",
  }),
}));
import { proxy } from "@/proxy";
describe("session refresh proxy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "info").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());
  it.each([false, true])(
    "observes verifier state across session processing without changing mutations (delete=%s)",
    async (remove) => {
      const name = "sb-project-auth-token-code-verifier";
      createClient.mockImplementation((_url, _key, options) => ({
        auth: {
          getUser: async () => {
            if (remove)
              options.cookies.setAll(
                [{ name, value: "", options: { path: "/", maxAge: 0 } }],
                {},
              );
            return { data: { user: null }, error: null };
          },
        },
      }));
      const request = new NextRequest(
        "https://app.example/auth/callback?code=private-code-canary",
        { headers: { cookie: `${name}=private-verifier-canary` } },
      );
      const response = await proxy(request);
      const events = vi
        .mocked(console.info)
        .mock.calls.map(([line]) => JSON.parse(line as string));
      expect(events[0]).toMatchObject({
        event: "auth.proxy.verifier_before",
        observation: { verifierPresent: true, verifierCookieCount: 1 },
      });
      expect(events.at(-1)).toMatchObject({
        event: "auth.proxy.verifier_after",
        observation: {
          verifierPresent: !remove,
          verifierCookieCount: remove ? 0 : 1,
        },
      });
      expect(new Set(events.map((event) => event.diagnosticId)).size).toBe(1);
      if (remove) {
        expect(events[1]).toMatchObject({
          event: "auth.proxy.cookie_mutation",
          classification: "legacy_verifier",
          operation: "delete",
          verifierRelated: true,
        });
        expect(response.cookies.get(name)?.maxAge).toBe(0);
        // Preserve existing NextRequest behavior, including its empty placeholder.
        expect(request.cookies.get(name)?.value).toBe("");
      }
      expect(JSON.stringify(events)).not.toMatch(/private-|code-verifier/);
    },
  );
  it("propagates refreshed cookies to both the request and response with no caching", async () => {
    createClient.mockImplementation((_url, _key, options) => {
      getUser.mockImplementation(async () => {
        options.cookies.setAll(
          [
            {
              name: "session",
              value: "refreshed",
              options: { path: "/", sameSite: "lax" },
            },
          ],
          { Pragma: "no-cache" },
        );
        return { data: { user: { id: "a" } }, error: null };
      });
      return { auth: { getUser } };
    });
    const request = new NextRequest("https://app.example/dashboard");
    const response = await proxy(request);
    expect(getUser).toHaveBeenCalledOnce();
    expect(request.cookies.get("session")?.value).toBe("refreshed");
    expect(response.cookies.get("session")?.value).toBe("refreshed");
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Pragma")).toBe("no-cache");
    const policy = response.headers.get("Content-Security-Policy");
    expect(policy).toContain("'strict-dynamic'");
    expect(
      response.headers.get("x-middleware-request-content-security-policy"),
    ).toBe(policy);
    const nonce = response.headers.get("x-middleware-request-x-nonce");
    expect(policy).toContain(`'nonce-${nonce}'`);
  });
});
