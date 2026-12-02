import { requestLimit } from "@/lib/security/request-limit";
import { NextResponse, type NextRequest } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getAppUrl } from "@/lib/supabase/config";
import { authDestination } from "@/modules/identity/auth-navigation";

// Fixed categories only: callback URLs, codes, cookie values and provider messages
// can contain credentials and must never enter application logs.
function reportCallbackFailure(category: string) {
  console.warn(JSON.stringify({ event: "auth.callback.failed", category }));
}

export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get("code");
  const next = authDestination(request.nextUrl.searchParams.get("next"));
  const locale =
    request.nextUrl.searchParams.get("locale") === "en" ? "en" : "fr";
  const supabase = await createSupabaseServerClient();
  let destination = `/login?notice=invalidLink&locale=${locale}`;
  if (code && code.length <= 2048 && supabase) {
    const limit = await requestLimit("callback");
    if (limit !== "allowed") {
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
    else {
      const category =
        error.code === "pkce_code_verifier_not_found"
          ? "missing_verifier"
          : error.code === "bad_code_verifier"
            ? "verifier_mismatch"
            : error.code === "flow_state_expired"
              ? "expired_flow"
              : error.code === "flow_state_not_found"
                ? "missing_or_consumed_flow"
                : "exchange_failed";
      reportCallbackFailure(category);
    }
  } else {
    reportCallbackFailure(
      !supabase ? "configuration_unavailable" : "invalid_code",
    );
  }
  const response = NextResponse.redirect(new URL(destination, getAppUrl()));
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}
