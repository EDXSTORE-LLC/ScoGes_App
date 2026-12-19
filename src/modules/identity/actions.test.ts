import { requestLimit } from "@/lib/security/request-limit";
vi.mock("@/lib/security/request-limit", () => ({
  requestLimit: vi.fn(async () => "allowed"),
}));
import { beforeEach, describe, expect, it, vi } from "vitest";
import { authText } from "./auth-messages";
const { auth, cookieStore } = vi.hoisted(() => ({
  auth: {
    signInWithPassword: vi.fn(),
    signUp: vi.fn(),
    resetPasswordForEmail: vi.fn(),
    updateUser: vi.fn(),
    signOut: vi.fn(),
    getUser: vi.fn(),
  },
  cookieStore: { has: vi.fn(() => false), delete: vi.fn() },
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(async () => ({ auth })),
}));
vi.mock("@/lib/supabase/config", () => ({
  getAppUrl: () => "https://app.example",
}));
vi.mock("next/headers", () => ({ cookies: vi.fn(async () => cookieStore) }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
}));
import {
  signInAction,
  signUpAction,
  requestPasswordResetAction,
  updatePasswordAction,
} from "./actions";

const form = (input: Record<string, string>) => {
  const data = new FormData();
  Object.entries(input).forEach(([key, value]) => data.set(key, value));
  return data;
};
describe("authentication actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cookieStore.has.mockReturnValue(false);
  });
  it.each(["limited", "unavailable"] as const)(
    "blocks protected side effects when limiter is %s",
    async (decision) => {
      vi.mocked(requestLimit).mockResolvedValueOnce(decision);
      expect(
        (
          await signInAction(
            { ok: false },
            form({ email: "a@example.com", password: "password123" }),
          )
        ).ok,
      ).toBe(false);
      expect(requestLimit).toHaveBeenCalled();
      expect(auth.signInWithPassword).not.toHaveBeenCalled();
    },
  );
  it("preserves English after login and still rejects hostile return destinations", async () => {
    auth.signInWithPassword.mockResolvedValue({ error: null });
    await expect(
      signInAction(
        { ok: false },
        form({
          email: "a@example.com",
          password: "password123",
          locale: "en",
          next: "https://evil.example",
        }),
      ),
    ).rejects.toThrow("REDIRECT:/dashboard?locale=en");
    cookieStore.has.mockReturnValue(true);
    await expect(
      signInAction(
        { ok: false },
        form({ email: "a@example.com", password: "password123", locale: "en" }),
      ),
    ).rejects.toThrow("REDIRECT:/invitations/accept?locale=en");
  });
  it("validates recovery email before contacting the provider", async () => {
    expect(
      (await requestPasswordResetAction({ ok: false }, form({ email: "bad" })))
        .ok,
    ).toBe(false);
    expect(auth.resetPasswordForEmail).not.toHaveBeenCalled();
  });
  for (const locale of ["fr", "en"] as const) {
    it.each([
      "Aa1!abcdefg",
      "aa1!abcdefgh",
      "AA1!ABCDEFGH",
      "Aa!!abcdefgh",
      "Aa12abcdefgh",
    ])(
      `rejects weak ${locale} signup/reset passwords before any protected side effect: %s`,
      async (password) => {
        const input = form({
          email: "a@example.com",
          password,
          confirmPassword: password,
          locale,
        });
        for (const action of [signUpAction, updatePasswordAction]) {
          expect(await action({ ok: false }, input)).toEqual({
            ok: false,
            message: authText(locale, "passwordInvalid"),
          });
        }
        expect(requestLimit).not.toHaveBeenCalled();
        expect(auth.signUp).not.toHaveBeenCalled();
        expect(auth.getUser).not.toHaveBeenCalled();
        expect(auth.updateUser).not.toHaveBeenCalled();
        expect(auth.signOut).not.toHaveBeenCalled();
      },
    );
    it(`reports safe ${locale} provider weak-password feedback on reset without signing out`, async () => {
      auth.getUser.mockResolvedValue({
        data: { user: { id: "actor", email_confirmed_at: "2026-01-01" } },
        error: null,
      });
      auth.updateUser.mockResolvedValue({
        error: { code: "weak_password", message: "private provider payload" },
      });
      expect(
        await updatePasswordAction(
          { ok: false },
          form({
            password: "Aa1!abcdefgh",
            confirmPassword: "Aa1!abcdefgh",
            locale,
          }),
        ),
      ).toEqual({ ok: false, message: authText(locale, "passwordRejected") });
      expect(auth.signOut).not.toHaveBeenCalled();
    });
  }
  it("requests PKCE recovery with the configured origin and a fixed destination", async () => {
    auth.resetPasswordForEmail.mockResolvedValue({ error: null });
    const result = await requestPasswordResetAction(
      { ok: false },
      form({
        email: "a@example.com",
        locale: "en",
        next: "https://evil.example",
      }),
    );
    expect(result).toEqual({ ok: true, message: authText("en", "checkEmail") });
    expect(auth.resetPasswordForEmail).toHaveBeenCalledOnce();
    expect(auth.resetPasswordForEmail).toHaveBeenCalledWith("a@example.com", {
      redirectTo:
        "https://app.example/auth/callback?next=%2Fauth%2Freset-password&locale=en",
    });
  });
  it("does not disclose provider error details or account existence", async () => {
    auth.signInWithPassword.mockResolvedValue({
      error: { message: "private internal details" },
    });
    expect(
      await signInAction(
        { ok: false },
        form({ email: "a@example.com", password: "password123" }),
      ),
    ).toEqual({ ok: false, message: authText("fr", "credentials") });
    auth.resetPasswordForEmail.mockResolvedValue({
      error: { code: "user_not_found" },
    });
    expect(
      (
        await requestPasswordResetAction(
          { ok: false },
          form({ email: "a@example.com" }),
        )
      ).message,
    ).toBe(authText("fr", "checkEmail"));
  });
  it("rejects mismatching passwords without creating an account", async () => {
    await signUpAction(
      { ok: false },
      form({
        email: "a@example.com",
        password: "Valid-PasswordAa1!",
        confirmPassword: "different",
      }),
    );
    expect(auth.signUp).not.toHaveBeenCalled();
  });

  for (const locale of ["fr", "en"] as const) {
    for (const [code, status, key] of [
      ["over_email_send_rate_limit", 429, "emailRateLimited"],
      ["over_request_rate_limit", 429, "rateLimited"],
      ["unknown_limit", 429, "rateLimited"],
      ["email_address_not_authorized", 400, "emailUnavailable"],
      ["signup_disabled", 403, "signupUnavailable"],
      ["email_provider_disabled", 422, "signupUnavailable"],
      ["weak_password", 422, "passwordRejected"],
      ["unexpected_failure", 500, "unavailable"],
    ] as const) {
      it(`returns safe ${locale} signup feedback for ${code}`, async () => {
        const log = vi.spyOn(console, "warn").mockImplementation(() => {});
        try {
          auth.signUp.mockResolvedValue({
            data: { session: null, user: null },
            error: {
              code,
              status,
              message: "private provider details a@example.com secret-password",
            },
          });
          const result = await signUpAction(
            { ok: false },
            form({
              email: "a@example.com",
              password: "Valid-PasswordAa1!",
              confirmPassword: "Valid-PasswordAa1!",
              locale,
            }),
          );
          expect(result).toEqual({ ok: false, message: authText(locale, key) });
          const output = JSON.stringify(log.mock.calls);
          expect(output).toContain("auth.signup.failed");
          expect(output).not.toMatch(
            /a@example.com|secret-password|private provider/,
          );
        } finally {
          log.mockRestore();
        }
      });
    }
  }
  it("keeps existing-account signup responses indistinguishable", async () => {
    for (const code of ["email_exists", "user_already_exists"]) {
      auth.signUp.mockResolvedValue({
        data: { session: null, user: null },
        error: { code, status: 422 },
      });
      expect(
        await signUpAction(
          { ok: false },
          form({
            email: "a@example.com",
            password: "Valid-PasswordAa1!",
            confirmPassword: "Valid-PasswordAa1!",
          }),
        ),
      ).toEqual({ ok: true, message: authText("fr", "checkEmail") });
    }
  });
  for (const locale of ["fr", "en"] as const) {
    it(`reports ${locale} recovery delivery failure without provider details or false success`, async () => {
      auth.resetPasswordForEmail.mockResolvedValue({
        error: {
          status: 500,
          code: "unexpected_failure",
          message: "SMTP private-password a@example.com",
        },
      });
      expect(
        await requestPasswordResetAction(
          { ok: false },
          form({ email: "a@example.com", locale }),
        ),
      ).toEqual({ ok: false, message: authText(locale, "unavailable") });
    });
  }
  it("requires email confirmation before a new account proceeds", async () => {
    auth.signUp.mockResolvedValue({ data: { session: null }, error: null });
    const result = await signUpAction(
      { ok: false },
      form({
        email: "a@example.com",
        password: "Valid-PasswordAa1!",
        confirmPassword: "Valid-PasswordAa1!",
        locale: "en",
      }),
    );
    expect(result.message).toBe(authText("en", "checkEmail"));
    expect(auth.signUp.mock.calls[0][0].options.data).toEqual({
      preferred_locale: "en",
    });
  });
  it("prevents return-URL injection after login", async () => {
    auth.signInWithPassword.mockResolvedValue({ error: null });
    await expect(
      signInAction(
        { ok: false },
        form({
          email: "a@example.com",
          password: "password123",
          next: "//evil.example",
        }),
      ),
    ).rejects.toThrow("REDIRECT:/dashboard");
  });
  it("requires a verified live identity before updating a password", async () => {
    auth.getUser.mockResolvedValue({ data: { user: null }, error: null });
    const result = await updatePasswordAction(
      { ok: false },
      form({
        password: "Valid-PasswordAa1!",
        confirmPassword: "Valid-PasswordAa1!",
      }),
    );
    expect(result.message).toBe(authText("fr", "invalidLink"));
    expect(auth.updateUser).not.toHaveBeenCalled();
  });
  it.each(["fr", "en"] as const)(
    "updates the password then revokes refresh sessions and asks for a new login",
    async (locale) => {
      auth.getUser.mockResolvedValue({
        data: { user: { email_confirmed_at: "2026-01-01" } },
        error: null,
      });
      auth.updateUser.mockResolvedValue({ error: null });
      auth.signOut.mockResolvedValue({ error: null });
      await expect(
        updatePasswordAction(
          { ok: false },
          form({
            password: "Valid-PasswordAa1!",
            confirmPassword: "Valid-PasswordAa1!",
            locale,
          }),
        ),
      ).rejects.toThrow(
        `REDIRECT:/login?notice=passwordUpdated&locale=${locale}`,
      );
      expect(auth.updateUser).toHaveBeenCalledTimes(1);
      expect(auth.updateUser).toHaveBeenCalledWith({
        password: "Valid-PasswordAa1!",
      });
      expect(auth.signOut).toHaveBeenCalledWith({ scope: "global" });
    },
  );
  it.each([
    ["fr", "AuthRetryableFetchError", 0, "passwordUpdateUnconfirmed"],
    ["en", "AuthApiError", 500, "passwordUpdateUnconfirmed"],
    ["fr", "AuthApiError", 400, "unavailable"],
    ["en", "AuthApiError", 400, "unavailable"],
  ] as const)(
    "returns a safe %s password update outcome (%s %s)",
    async (locale, name, status, message) => {
      auth.getUser.mockResolvedValue({
        data: {
          user: { id: "verified-user", email_confirmed_at: "2026-01-01" },
        },
        error: null,
      });
      const password = "Valid-PasswordAa1!";
      const warn = vi.spyOn(console, "warn");
      const log = vi.spyOn(console, "log");
      const logError = vi.spyOn(console, "error");
      auth.updateUser.mockResolvedValue({
        error: {
          name,
          status,
          message: `private provider payload: ${password}`,
        },
      });
      try {
        expect(
          await updatePasswordAction(
            { ok: false },
            form({ password, confirmPassword: password, locale }),
          ),
        ).toEqual({ ok: false, message: authText(locale, message) });
        expect(auth.updateUser).toHaveBeenCalledTimes(1);
        expect(auth.signOut).not.toHaveBeenCalled();
        expect(warn).not.toHaveBeenCalled();
        expect(log).not.toHaveBeenCalled();
        expect(logError).not.toHaveBeenCalled();
      } finally {
        warn.mockRestore();
        log.mockRestore();
        logError.mockRestore();
      }
    },
  );
});

it.each(["limited", "unavailable"] as const)(
  "blocks signup, recovery and password writes on %s",
  async (decision) => {
    const input = form({
      email: "a@example.com",
      password: "Valid-PasswordAa1!",
      confirmPassword: "Valid-PasswordAa1!",
      locale: "en",
    });
    for (const [action, scope, effect] of [
      [signUpAction, "signup", auth.signUp],
      [requestPasswordResetAction, "recovery", auth.resetPasswordForEmail],
      [updatePasswordAction, "password", auth.updateUser],
    ] as const) {
      vi.clearAllMocks();
      auth.getUser.mockResolvedValue({
        data: {
          user: { id: "verified-user", email_confirmed_at: "2026-11-10" },
        },
        error: null,
      });
      vi.mocked(requestLimit).mockResolvedValueOnce(decision);
      expect((await action({ ok: false }, input)).message).toBe(
        authText("en", decision === "limited" ? "rateLimited" : "unavailable"),
      );
      expect(requestLimit).toHaveBeenCalledWith(
        scope,
        ...(scope === "password" ? ["verified-user"] : []),
      );
      expect(effect).not.toHaveBeenCalled();
    }
  },
);
