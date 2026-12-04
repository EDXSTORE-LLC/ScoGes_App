import { requestLimit } from "@/lib/security/request-limit";
import { NextResponse, type NextRequest } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getAppUrl } from "@/lib/supabase/config";
import { authDestination } from "@/modules/identity/auth-navigation";
import {
  diagnosticId,
  exchangeCategory,
  reportAuthDiagnostic,
  verifierObservation,
} from "@/modules/identity/auth-diagnostics";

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
    const diagnostic = diagnosticId();
    const observation = verifierObservation(
      request.cookies.getAll().map(({ name }) => name),
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      code,
      flowId,
    );
    reportAuthDiagnostic(diagnostic, {
      event: "auth.callback.exchange_start",
      observation,
    });
    let result: Awaited<
      ReturnType<typeof supabase.auth.exchangeCodeForSession>
    >;
    try {
      result = await supabase.auth.exchangeCodeForSession(
        code,
        flowId && flowId.length <= 128 ? { flowId } : undefined,
      );
    } catch (error) {
      reportAuthDiagnostic(diagnostic, {
        event: "auth.callback.exchange_failed",
        category: "exchange_failed",
        observation,
      });
      throw error;
    }
    const { error } = result;
    if (!error) {
      destination = `${next}?locale=${locale}`;
      reportAuthDiagnostic(diagnostic, {
        event: "auth.callback.exchange_success",
        observation,
      });
    } else {
      const category = exchangeCategory(error.code);
      reportAuthDiagnostic(diagnostic, {
        event: "auth.callback.exchange_failed",
        category,
        observation,
      });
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
