import { requestLimit } from "@/lib/security/request-limit";
vi.mock("@/lib/security/request-limit", () => ({
  requestLimit: vi.fn(async () => "allowed"),
}));
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const { exchange, recovery } = vi.hoisted(() => ({
  exchange: vi.fn(),
  recovery: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(async () => ({
    auth: { exchangeCodeForSession: exchange, resetPasswordForEmail: recovery },
  })),
}));
vi.mock("@/lib/supabase/config", () => ({
  getAppUrl: () => "https://app.example",
}));
import { GET } from "./route";
describe("PKCE callback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
  });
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
    expect(recovery).not.toHaveBeenCalled();
    const events = vi
      .mocked(console.info)
      .mock.calls.map(([line]) => JSON.parse(line as string));
    expect(events.map((e) => e.event)).toEqual([
      "auth.callback.exchange_start",
      "auth.callback.exchange_success",
    ]);
    expect(events[0].diagnosticId).toBe(events[1].diagnosticId);
  });
  it("observes verifier cookie presence without emitting any cookie or code contents", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.supabase.co");
    exchange.mockResolvedValue({
      error: { code: "bad_code_verifier", message: "private-provider" },
    });
    const request = new NextRequest(
      "https://app.example/auth/callback?code=private-code&sb_flow_id=private-flow",
      {
        headers: {
          cookie:
            "sb-project-auth-token-code-verifier=private-verifier; unrelated=private-cookie",
        },
      },
    );
    await GET(request);
    const events = vi
      .mocked(console.info)
      .mock.calls.map(([line]) => JSON.parse(line as string));
    expect(events[0].observation).toMatchObject({
      legacyVerifierPresent: true,
      codePresent: true,
      flowIdPresent: true,
    });
    expect(events[1]).toMatchObject({
      event: "auth.callback.exchange_failed",
      category: "verifier_mismatch",
    });
    expect(JSON.stringify(events)).not.toContain("private-");
    vi.unstubAllEnvs();
  });
  it.each([
    ["pkce_code_verifier_not_found", "missing_verifier"],
    ["bad_code_verifier", "verifier_mismatch"],
    ["flow_state_expired", "expired_flow"],
    ["flow_state_not_found", "missing_or_consumed_flow"],
    ["private-provider-payload", "exchange_failed"],
  ])("logs only a fixed category for %s", async (code, category) => {
    exchange.mockResolvedValue({
      error: { code, message: "private-provider-message" },
    });
    for (const locale of ["fr", "en"]) {
      const response = await GET(
        new NextRequest(
          `https://app.example/auth/callback?code=private-code&next=%2Fauth%2Freset-password&locale=${locale}`,
        ),
      );
      expect(response.headers.get("location")).toBe(
        `https://app.example/login?notice=invalidLink&locale=${locale}`,
      );
      expect(console.warn).toHaveBeenLastCalledWith(
        JSON.stringify({ event: "auth.callback.failed", category }),
      );
    }
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain(
      "private-",
    );
    expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain(
      "private-",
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
