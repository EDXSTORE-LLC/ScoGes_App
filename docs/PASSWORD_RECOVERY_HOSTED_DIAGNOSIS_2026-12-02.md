# Hosted password recovery diagnosis — 2026-12-02

Status: **BLOCKED — diagnostic instrumentation only; no recovery fix claimed.**

## Reproduction and evidence

The single fresh request for the owner-approved tagged English synthetic account
was initiated at 17:19:01 UTC from the protected Sprint 1 Preview. Supabase logged
`user_recovery_requested` with POST 200 at 17:19:06, then verification/login GET 303
at 17:29:32. Scoped, read-only flow metadata confirms recovery with S256 and code
issuance at 17:29:32.954. No token, code, challenge or session values were selected.

Vercel Request Logs show GET `/auth/callback` returning 307 at 17:29:33.554 on the
reviewed Preview deployment. Redis was called; no Supabase token request was shown.
The owner observed `notice=invalidLink`. This is consistent with a missing PKCE
verifier, but the existing callback does not log the exchange error category.
The exact cookie-loss mechanism has **not** been proven. The owner confirms the
request and return used the Codex in-app browser, without deliberate storage
clearing or profile changes. Do not blame user behavior or assert tab isolation.

## Configuration and implementation

- Site URL: existing `http://localhost:3000`, unchanged.
- All six exact Preview callbacks remain allowlisted, including both reset locales.
- Recovery template uses `{{ .ConfirmationURL }}`; no mismatch established.
- Installed SSR 0.12.7/auth-js 2.116.0 uses PKCE, not token-hash verification.
- `invalidLink` is the default for absent/oversized code, missing configuration or
  exchange failure. Limiter denial uses `unavailable` instead.
- The callback limiter is inside the valid-code/configuration branch. The observed
  Redis request and absence of a token request narrow the failure to local exchange.
- Installed-client synthetic probe with no verifier returns
  `pkce_code_verifier_not_found` before any network request.
- Existing cookie getAll/setAll, proxy session refresh, destination allowlist,
  private no-store and no-referrer behavior are preserved. No duplicate exchange
  or premature token consumption has been established.

## Bounded diagnostic change

`src/app/auth/callback/route.ts` now emits only a fixed failure category for missing
verifier, verifier mismatch, expired/missing flow, other exchange failure, or
invalid callback/configuration. It never emits the URL, code, cookie values,
provider message, token, or arbitrary provider error code. This changes no
acceptance, redirects, token semantics or security controls.

Tests exercise category allowlisting and unchanged French/English safe redirects,
including rejection of private provider payloads in log output. Existing recovery
E2E coverage remains required; mocked tests do not establish hosted recovery.

## Verification checkpoint

- Lint, typecheck and production build: passed.
- Unit/contract tests: 264 passed.
- CI safety guards: 14 passed.
- Database authorization/tenant and invitation assertions: passed; transaction rolled back.
- Initial local browser run: 11 passed, 1 production-CSP assertion failed because
  the runner reused an existing development server. A dedicated production-port
  rerun passed all 12 tests, including CSP/callback privacy headers. No CSP rule was weakened.
- Dependency audit: failed, 1 critical / 1 high / 2 moderate. Critical cross-spawn
  (GHSA-ghv9-86vm-4v8m) and high minimatch (GHSA-cf2h-pxjq-68xw) block quality gates.
  Dependency changes are outside this recovery-only authorization.
- Full disposable-service integration/email E2E requires CI; no local Docker found.
- Hosted update, old/new-password authentication, French recovery and reused-link
  checks remain unverified. No further recovery email requested after reproduction.

## Boundaries

No recovery template, allowlist, Auth setting, database schema, password, Vercel
protection, public access, Production deployment or unrelated feature changed.
No Admin-password fallback. No merge, Sprint 1 closure or Sprint 2 authorization.
The diagnostic branch requires review, current-head CI and controlled protected
Preview availability before any further authorized hosted retest.
