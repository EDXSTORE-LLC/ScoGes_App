import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { getSupabaseBrowserConfig } from "@/lib/supabase/config";
import {
  cookieWriteDiagnostics,
  type CookieWriteDiagnostics,
} from "./cookie-diagnostics";

export async function createSupabaseServerClient(
  diagnostics?: CookieWriteDiagnostics,
) {
  const config = getSupabaseBrowserConfig();

  if (!config) {
    return null;
  }

  const cookieStore = await cookies();
  const observation =
    diagnostics ?? cookieWriteDiagnostics(crypto.randomUUID(), config.url);

  return createServerClient(config.url, config.key, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet, headers) {
        observation.invoked(
          cookiesToSet.map(({ name }) => name),
          headers,
        );
        try {
          cookiesToSet.forEach(({ name, value, options }) => {
            try {
              cookieStore.set(name, value, options);
            } catch (error) {
              observation.write(name, options, false);
              throw error; // Preserve the existing stop-on-first-write-error behavior.
            }
            observation.write(name, options, true);
          });
        } catch {
          // Server Components cannot always write cookies; Server Actions and Route Handlers can.
        }
      },
    },
  });
}
