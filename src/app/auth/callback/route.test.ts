import { requestLimit } from "@/lib/security/request-limit";
vi.mock("@/lib/security/request-limit", () => ({
  requestLimit: vi.fn(async () => "allowed"),
}));
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const { exchange } = vi.hoisted(() => ({ exchange: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(async () => ({
    auth: { exchangeCodeForSession: exchange },
  })),
}));
vi.mock("@/lib/supabase/config", () => ({
  getAppUrl: () => "https://app.example",
}));
import { GET } from "./route";
describe("PKCE callback", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());
  it.each([
    ["fr", "flow_state_expired", "expired_flow"],
    ["en", "pkce_code_verifier_not_found", "missing_verifier"],
    ["en", "flow_state_not_found", "invalid_or_used_code"],
    ["fr", "private-provider-code", "provider_rejected"],
    ["en", "private-provider-code", "provider_rejected"],
  ])(
    "returns a safe %s redirect and warning for %s",
    async (locale, code, category) => {
      const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
      exchange.mockResolvedValue({
        error: { code, message: "private-provider-message" },
      });
      const response = await GET(
        new NextRequest(
          `https://app.example/auth/callback?code=private-auth-code&next=%2Fauth%2Freset-password&locale=${locale}`,
        ),
      );
      expect(response.headers.get("location")).toBe(
        `https://app.example/login?notice=invalidLink&locale=${locale}`,
      );
      expect(warning.mock.calls).toEqual([
        [JSON.stringify({ event: "auth.recovery.callback_failed", category })],
      ]);
    },
  );
  it("rejects missing and expired codes with a safe notice", async () => {
    let response = await GET(
      new NextRequest("https://hostile.example/auth/callback"),
    );
    expect(response.headers.get("location")).toBe(
      "https://app.example/login?notice=invalidLink&locale=fr",
    );
    expect(exchange).not.toHaveBeenCalled();
    exchange.mockResolvedValue({ error: { message: "private auth error" } });
    response = await GET(
      new NextRequest("https://hostile.example/auth/callback?code=expired"),
    );
    expect(response.headers.get("location")).not.toContain("private");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });
  it("exchanges the PKCE code and ignores arbitrary destination URLs", async () => {
    exchange.mockResolvedValue({ error: null });
    const response = await GET(
      new NextRequest(
        "https://hostile.example/auth/callback?code=valid&next=https://evil.example&locale=en&sb_flow_id=flow",
      ),
    );
    expect(exchange).toHaveBeenCalledWith("valid", { flowId: "flow" });
    expect(response.headers.get("location")).toBe(
      "https://app.example/dashboard?locale=en",
    );
  });
  it("routes recovery only to the allowed reset page", async () => {
    exchange.mockResolvedValue({ error: null });
    const response = await GET(
      new NextRequest(
        "https://app.example/auth/callback?code=valid&next=/auth/reset-password",
      ),
    );
    expect(response.headers.get("location")).toBe(
      "https://app.example/auth/reset-password?locale=fr",
    );
  });
});

it.each(["limited", "unavailable"] as const)(
  "does not exchange a callback code when limiter is %s",
  async (decision) => {
    vi.clearAllMocks();
    vi.mocked(requestLimit).mockResolvedValueOnce(decision);
    const response = await GET(
      new NextRequest(
        "https://app.example/auth/callback?code=synthetic&locale=en",
      ),
    );
    expect(exchange).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toBe(
      "https://app.example/login?notice=unavailable&locale=en",
    );
  },
);
