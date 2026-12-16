import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { getSupabaseBrowserConfig } from "@/lib/supabase/config";
import { getLocale } from "@/i18n/messages";
import { localeHeader } from "@/i18n/navigation";
import { createContentPolicy } from "@/lib/security/content-policy";
import {
  cookieClassification,
  cookiePresence,
  reportCookieDiagnostic,
} from "@/lib/supabase/cookie-diagnostics";

export async function proxy(request: NextRequest) {
  const { nonce, policy } = createContentPolicy({
    development: process.env.NODE_ENV === "development",
    https: request.nextUrl.protocol === "https:",
    backendUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
  });
  // Next.js reads the request CSP to nonce framework scripts during rendering.
  // Always overwrite incoming values; a client may not choose the policy/nonce.
  request.headers.set("x-nonce", nonce);
  request.headers.set("Content-Security-Policy", policy);
  // Overwrite client headers; this value selects presentation, never authority.
  request.headers.set(
    localeHeader,
    getLocale(request.nextUrl.searchParams.get("locale")),
  );
  let response = NextResponse.next({ request: { headers: request.headers } });
  function finish() {
    response.headers.set("Content-Security-Policy", policy);
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  }
  const path = request.nextUrl.pathname;
  const needsSession =
    ["/login", "/signup", "/onboarding"].includes(path) ||
    ["/auth", "/invitations", "/dashboard"].some(
      (prefix) => path === prefix || path.startsWith(`${prefix}/`),
    );
  if (!needsSession) return finish();
  const config = getSupabaseBrowserConfig();
  if (!config) return finish();
  const diagnostic = crypto.randomUUID();
  // NextRequest.cookies.set(name, "") retains the name. Track response
  // deletions separately to describe the effective post-proxy state accurately.
  const removedCookieNames = new Set<string>();
  reportCookieDiagnostic(diagnostic, {
    event: "auth.proxy.verifier_before",
    observation: cookiePresence(
      request.cookies.getAll().map(({ name }) => name),
      config.url,
    ),
  });
  const supabase = createServerClient(config.url, config.key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(cookies, headers) {
        cookies.forEach(({ name, options }) => {
          const classification = cookieClassification(name, config.url);
          const removing =
            (options.maxAge !== undefined && options.maxAge <= 0) ||
            (options.expires !== undefined &&
              new Date(options.expires).getTime() <= Date.now());
          if (removing) removedCookieNames.add(name);
          else removedCookieNames.delete(name);
          reportCookieDiagnostic(diagnostic, {
            event: "auth.proxy.cookie_mutation",
            classification,
            operation: removing ? "delete" : "set",
            verifierRelated:
              classification === "legacy_verifier" ||
              classification === "flow_verifier",
          });
        });
        cookies.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request: { headers: request.headers } });
        cookies.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, options),
        );
        Object.entries(headers ?? {}).forEach(([name, value]) =>
          response.headers.set(name, value),
        );
      },
    },
  });
  // Refresh cookies here; server pages/actions still verify identity with getUser.
  try {
    await supabase.auth.getUser();
  } finally {
    reportCookieDiagnostic(diagnostic, {
      event: "auth.proxy.verifier_after",
      observation: cookiePresence(
        request.cookies
          .getAll()
          .map(({ name }) => name)
          .filter((name) => !removedCookieNames.has(name)),
        config.url,
      ),
    });
  }
  return finish();
}

export const config = {
  matcher: [
    "/((?!api(?:/|$)|_next/|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
