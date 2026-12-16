# Hosted password recovery diagnosis — 2026-12-02

Status: **BLOCKED — diagnostic instrumentation only; no recovery fix claimed.**

## Cookie delivery instrumentation — 2026-12-16

Owner-authorized instrumentation observes adapter writes, recovery completion,
browser name presence and proxy mutations. It is not a recovery fix and does not
authorize a recovery email, merge, Production deployment or Sprint 1 closure.

- `auth.cookies.set_all`: requested count, fixed name classifications, verifier
  inclusion and presence-only flags for the headers argument and Cache-Control,
  Expires and Pragma. Raw names/header values are never logged.
- `auth.cookies.write`: `cookie_write_success` or `cookie_write_failed`, fixed
  classification and safe option classes (root/other/unspecified Path,
  SameSite, Secure/HttpOnly booleans, Domain presence, Max-Age presence and
  delete/persistent/unspecified class). Exceptions never enter logs. Existing
  catch-and-stop behavior is retained; later cookies are not retried.
- `auth.recovery.cookie_completion`: shares the existing recovery UUID; records
  setAll invocation, verifier attempt, requested/successful verifier write counts
  and whether all requested verifier writes succeeded (false for zero requests).
  Counts describe operations, including requested deletions, not unique stored
  cookies. A successful `cookies().set` does not prove HTTP delivery.
- `auth.recovery.browser_cookie_observation`: once per successful action UUID,
  browser console only, using the existing JSON diagnostic channel; name-presence
  booleans and a verifier-cookie/chunk count. Index/session/unrelated cookies are
  excluded. No endpoint, beacon, analytics provider or additional action is used.
  Cookie-access denial produces no observation, never a fabricated absence.
- `auth.proxy.verifier_before` / `auth.proxy.verifier_after`: share a separate
  proxy UUID. Before observes incoming names. After observes effective names
  following session processing, excluding explicit expiry/deletion mutations:
  NextRequest retains empty cookie-name placeholders when the existing proxy
  writes a deletion. No actual request/response behavior is changed.
- `auth.proxy.cookie_mutation`: fixed classification, set/delete operation and
  verifier-related flag. These indicate requested proxy mutations; they do not
  prove the browser applied a response. Hosting request grouping/timestamps link
  proxy and callback events; their UUIDs are not cross-request identities.

The recovery action returns its non-secret UUID solely for browser correlation.
No flow ID, cookie, callback parameter, retry, attribute or destination is added.
PKCE verifier selection, callback handling and FR/EN messages remain unchanged.
Adapter diagnostics apply to existing server clients; proxy observations apply
only where existing session processing already runs. No credentials or values,
hashes, codes, tokens, URLs or provider-private messages are logged.

Potential cache-header issue, deliberately unchanged: the server adapter ignores
the SDK's second headers argument, as the documented Server Component adapter
does. The proxy already forwards those headers and enforces private/no-store.
New presence flags expose SDK requests; this mission does not change response
semantics or claim headers were delivered.

Next controlled retest still requires owner authorization. Capture browser console
observations promptly; absence of a console event does not prove absent storage.
Outgoing HTTP Set-Cookie delivery remains unproven without a sanitized response
capture; adapter success plus browser presence can narrow the boundary but must
not be represented as a raw response-header observation.

Local validation checkpoint: frozen install, changed-file formatting, isolated
checkout lint/type generation/typecheck/build, 284 unit/contract tests, 14 CI
guards and redacted Gitleaks history/source scans passed. The production browser
subset passed 10 cases; two login cases could not pass without configured Auth
services. An earlier development-mode invocation failed a production nonce check
and skipped 11 service-dependent cases; it is not clean E2E evidence. Docker is
unavailable locally; isolated integration, migration/replay, tenant isolation,
authorization, Redis, SMTP and all 40 browser cases require current-head CI.

Deployment gate remains blocked: refreshed dependency audit reports 1 low
(`minimatch` 11.0.8) and 2 moderate (`semver` 7.8.5 and 6.3.1) findings, with
0 high/critical. Package/lock files are unchanged. Zero findings is explicitly
required by the owner; the normal CI high-severity threshold cannot waive that
requirement. Dependency remediation is outside this instrumentation change.

## Bounded correlation instrumentation — 2026-12-04

Owner-authorized diagnostic update retains recovery semantics. Each recovery
server-action entry receives a fresh UUID and timestamp. Fixed events
`auth.recovery.request.entered`, `auth.recovery.request.supabase_start` and
`auth.recovery.request.supabase_result` correlate one invocation with its single
provider call. Results contain only success, fixed category and duration. Entry
metadata contains fixed user-agent classifications and Origin/Referer match,
server-action and fetch-mode booleans. These client-controlled observations are
not authorization or proof of a human/scanner identity.

Callback events `auth.callback.exchange_start`, `auth.callback.exchange_success`
and `auth.callback.exchange_failed` share a separate generated callback UUID.
They observe expected verifier-cookie **name presence**, code presence and flow-ID
presence only. Name presence does not establish a nonempty, valid or selected
verifier. No values, hashes, raw headers, URLs, email addresses, provider messages,
tokens or cookie names enter these events. Existing fixed failure categories and
FR/EN safe redirects remain unchanged. Unexpected exceptions are logged under a
fixed failure category and rethrown, preserving existing failure behavior.

Action IDs and callback IDs are intentionally independent: no extra cookie or
callback parameter links them. Use timestamp and the hosting platform's request
grouping to correlate them; do not claim deterministic cross-system identity from
timestamps alone. No flow-ID experimental feature, retry, cookie behavior,
Supabase setting, email template, rate limit or redirect allowlist changes.

Read-only evidence for December 3 confirms two distinct recovery requests for the
same synthetic account, with matching server-fetch user agents. The second
request follows the first `expired_flow` callback and cannot explain that first
failure. The request initiator remains unproven; do not attribute it to the owner.
The SDK can remove verifier state on exchange error, and a new recovery request
replaces its legacy/latest verifier. Those mechanisms are not themselves proof
of what produced the observed later `missing_verifier` callback.

The older verification/audit statements below are historical. Dependency
remediation was subsequently merged in PR #15; synchronized head `5f71802` passed
CI #116 with a zero-finding audit. This instrumentation requires its own complete
current-head validation before it is considered ready for another separately
authorized hosted attempt. PR #14 remains Draft; no hosted recovery request is
authorized by implementing these diagnostics.

Local instrumentation verification: frozen install, changed-file formatting,
lint, route generation, typecheck, 14 CI guards, 275 unit/contract tests and a
production build passed in an isolated clean worktree. Ten local production-mode
public/Auth/header browser checks passed without a recovery email. Audit reports
zero findings at every severity. Local Docker is unavailable; the complete
disposable Supabase, migration/replay, tenant/authorization, Redis, SMTP, secret
scan and full browser gates must run on the new-head CI, not be inferred from
these local checks. Existing `debug.log` remains outside the commit and its
SHA-256 is unchanged from the pre-edit observation.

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
