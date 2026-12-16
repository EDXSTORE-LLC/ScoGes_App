"use server";
import { requestLimit } from "@/lib/security/request-limit";
import { localizedPath } from "@/i18n/navigation";

import { cookies, headers } from "next/headers";
import {
  diagnosticId,
  reportAuthDiagnostic,
  requestObservation,
} from "./auth-diagnostics";
import { redirect } from "next/navigation";
import { getAppUrl } from "@/lib/supabase/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  cookieWriteDiagnostics,
  reportCookieDiagnostic,
} from "@/lib/supabase/cookie-diagnostics";
import {
  emailSchema,
  passwordSchema,
  signInSchema,
  signUpSchema,
} from "./schemas";
import {
  activeTenantCookie,
  authDestination,
  invitationCookie,
} from "./auth-navigation";
import { authReply, formLocale, type AuthActionState } from "./auth-state";
import type { AuthMessageKey } from "./auth-messages";
export type { AuthActionState } from "./auth-state";

const signupErrors = new Map<string, AuthMessageKey>([
  ["over_email_send_rate_limit", "emailRateLimited"],
  ["over_request_rate_limit", "rateLimited"],
  ["email_address_not_authorized", "emailUnavailable"],
  ["signup_disabled", "signupUnavailable"],
  ["email_provider_disabled", "signupUnavailable"],
  ["weak_password", "passwordRejected"],
]);

function callbackUrl(form: FormData, next: string) {
  const url = new URL("/auth/callback", getAppUrl());
  url.searchParams.set("next", next);
  url.searchParams.set("locale", formLocale(form));
  return url.toString();
}

export async function signInAction(
  _: AuthActionState,
  form: FormData,
): Promise<AuthActionState> {
  const parsed = signInSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return authReply(form, false, "invalid");
  const limit = await requestLimit("login");
  if (limit !== "allowed")
    return authReply(
      form,
      false,
      limit === "limited" ? "rateLimited" : "unavailable",
    );
  const supabase = await createSupabaseServerClient();
  if (!supabase) return authReply(form, false, "unavailable");
  const { error } = await supabase.auth.signInWithPassword(parsed.data);
  if (error) return authReply(form, false, "credentials");
  const pendingInvitation = (await cookies()).has(invitationCookie);
  redirect(
    localizedPath(
      pendingInvitation
        ? "/invitations/accept"
        : authDestination(form.get("next")),
      formLocale(form),
    ),
  );
}

export async function signUpAction(
  _: AuthActionState,
  form: FormData,
): Promise<AuthActionState> {
  const parsed = signUpSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return authReply(form, false, "passwordInvalid");
  const limit = await requestLimit("signup");
  if (limit !== "allowed")
    return authReply(
      form,
      false,
      limit === "limited" ? "rateLimited" : "unavailable",
    );
  const supabase = await createSupabaseServerClient();
  if (!supabase) return authReply(form, false, "unavailable");
  const destination = (await cookies()).has(invitationCookie)
    ? "/invitations/accept"
    : authDestination(form.get("next"));
  const { data, error } = await supabase.auth.signUp({
    email: parsed.data.email,
    password: parsed.data.password,
    options: {
      emailRedirectTo: callbackUrl(form, destination),
      data: { preferred_locale: formLocale(form) },
    },
  });
  if (
    error &&
    !["user_already_exists", "email_exists"].includes(error.code ?? "")
  ) {
    const message =
      signupErrors.get(error.code ?? "") ??
      (error.status === 429 ? "rateLimited" : "unavailable");
    // Never log provider messages, addresses, credentials, cookies or raw payloads.
    console.warn(
      JSON.stringify({
        event: "auth.signup.failed",
        category: message,
        status:
          typeof error.status === "number" &&
          Number.isInteger(error.status) &&
          error.status >= 400 &&
          error.status <= 599
            ? error.status
            : null,
      }),
    );
    return authReply(form, false, message);
  }
  if (data.session) redirect(localizedPath(destination, formLocale(form)));
  return authReply(form, true, "checkEmail");
}

export async function requestPasswordResetAction(
  _: AuthActionState,
  form: FormData,
): Promise<AuthActionState> {
  const diagnostic = diagnosticId();
  let observation = requestObservation(new Headers(), getAppUrl());
  try {
    observation = requestObservation(await headers(), getAppUrl());
  } catch {
    /* Missing diagnostic headers must not alter recovery behavior. */
  }
  reportAuthDiagnostic(diagnostic, {
    event: "auth.recovery.request.entered",
    observation,
  });
  const parsed = emailSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return authReply(form, false, "invalid");
  const limit = await requestLimit("recovery");
  if (limit !== "allowed")
    return authReply(
      form,
      false,
      limit === "limited" ? "rateLimited" : "unavailable",
    );
  const cookieDiagnostic = cookieWriteDiagnostics(
    diagnostic,
    process.env.NEXT_PUBLIC_SUPABASE_URL,
  );
  const supabase = await createSupabaseServerClient(cookieDiagnostic);
  if (!supabase) return authReply(form, false, "unavailable");
  reportAuthDiagnostic(diagnostic, {
    event: "auth.recovery.request.supabase_start",
  });
  const started = performance.now();
  let result: Awaited<ReturnType<typeof supabase.auth.resetPasswordForEmail>>;
  try {
    result = await supabase.auth.resetPasswordForEmail(parsed.data.email, {
      redirectTo: callbackUrl(form, "/auth/reset-password"),
    });
  } catch (error) {
    reportAuthDiagnostic(diagnostic, {
      event: "auth.recovery.request.supabase_result",
      success: false,
      category: "unexpected_failure",
      elapsedMs: Math.round(performance.now() - started),
    });
    throw error;
  }
  const { error } = result;
  if (!error)
    reportCookieDiagnostic(diagnostic, {
      event: "auth.recovery.cookie_completion",
      observation: cookieDiagnostic.snapshot(),
    });
  reportAuthDiagnostic(diagnostic, {
    event: "auth.recovery.request.supabase_result",
    success: !error,
    category: !error
      ? "none"
      : error.code === "over_email_send_rate_limit" ||
          error.code === "over_request_rate_limit"
        ? "rate_limited"
        : "provider_rejected",
    elapsedMs: Math.round(performance.now() - started),
  });
  if (error && error.code !== "user_not_found")
    return authReply(form, false, "unavailable");
  return {
    ...authReply(form, true, "checkEmail"),
    ...(!error ? { recoveryDiagnosticId: diagnostic } : {}),
  };
}

export async function updatePasswordAction(
  _: AuthActionState,
  form: FormData,
): Promise<AuthActionState> {
  const parsed = passwordSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return authReply(form, false, "passwordInvalid");
  const supabase = await createSupabaseServerClient();
  if (!supabase) return authReply(form, false, "unavailable");
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();
  if (userError || !user?.email_confirmed_at)
    return authReply(form, false, "invalidLink");
  const limit = await requestLimit("password", user.id);
  if (limit !== "allowed")
    return authReply(
      form,
      false,
      limit === "limited" ? "rateLimited" : "unavailable",
    );
  const { error } = await supabase.auth.updateUser({
    password: parsed.data.password,
  });
  if (error)
    return authReply(
      form,
      false,
      error.code === "weak_password" ? "passwordRejected" : "unavailable",
    );
  const { error: signOutError } = await supabase.auth.signOut({
    scope: "global",
  });
  if (signOutError) return authReply(form, false, "passwordSignoutFailed");
  (await cookies()).delete(activeTenantCookie);
  redirect(`/login?notice=passwordUpdated&locale=${formLocale(form)}`);
}

export async function signOutAction(form: FormData) {
  const supabase = await createSupabaseServerClient();
  if (supabase) {
    const { error } = await supabase.auth.signOut();
    if (error) throw new Error("Unable to sign out. Please retry.");
  }
  const store = await cookies();
  store.delete(invitationCookie);
  store.delete(activeTenantCookie);
  redirect(localizedPath("/login", formLocale(form)));
}
