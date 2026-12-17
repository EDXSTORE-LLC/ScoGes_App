import { requestLimit } from "@/lib/security/request-limit";
import { NextResponse, type NextRequest } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getAppUrl } from "@/lib/supabase/config";
import { authDestination } from "@/modules/identity/auth-navigation";

function recoveryExchangeFailure(code: string | undefined) {
  switch (code) {
    case "flow_state_expired":
      return "expired_flow";
    case "pkce_code_verifier_not_found":
      return "missing_verifier";
    case "flow_state_not_found":
      return "invalid_or_used_code";
    default:
      return "provider_rejected";
  }
}

export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get("code");
  const next = authDestination(request.nextUrl.searchParams.get("next"));
  const locale =
    request.nextUrl.searchParams.get("locale") === "en" ? "en" : "fr";
  const supabase = await createSupabaseServerClient();
  const warnRecoveryFailure = (
    category:
      | ReturnType<typeof recoveryExchangeFailure>
      | "configuration_unavailable"
      | "rate_limited"
      | "rate_limit_unavailable",
  ) => {
    if (next === "/auth/reset-password") {
      console.warn(
        JSON.stringify({ event: "auth.recovery.callback_failed", category }),
      );
    }
  };
  let destination = `/login?notice=invalidLink&locale=${locale}`;
  if (code && code.length <= 2048 && supabase) {
    const limit = await requestLimit("callback");
    if (limit !== "allowed") {
      warnRecoveryFailure(
        limit === "limited" ? "rate_limited" : "rate_limit_unavailable",
      );
      const response = NextResponse.redirect(
        new URL(`/login?notice=unavailable&locale=${locale}`, getAppUrl()),
      );
      response.headers.set("Cache-Control", "private, no-store");
      response.headers.set("Referrer-Policy", "no-referrer");
      return response;
    }
    const flowId = request.nextUrl.searchParams.get("sb_flow_id");
    const { error } = await supabase.auth.exchangeCodeForSession(
      code,
      flowId && flowId.length <= 128 ? { flowId } : undefined,
    );
    if (!error) destination = `${next}?locale=${locale}`;
    else warnRecoveryFailure(recoveryExchangeFailure(error.code));
  } else {
    warnRecoveryFailure(
      supabase ? "invalid_or_used_code" : "configuration_unavailable",
    );
  }
  const response = NextResponse.redirect(new URL(destination, getAppUrl()));
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}
