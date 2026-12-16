# Dependency security remediation — 2026-12-16

## Scope and preservation

Owner-authorized dependency-only work starts from refreshed `origin/main`
`86b286cfa1b1ea079ba926a4ad4d106e59e3f492` on isolated branch
`fix/dependency-audit-2026-12-16`. No PR #14 instrumentation is included.
Local PR #14 commit `517a4fb2b40e0e04c985a56245628d29538a16b5` remains on
`fix/sprint-1-password-recovery`; its remote remains
`cda1cb9c23e4758681ff42e1ac15fe672997a45c`, Draft and unmerged.
The original worktree and pre-existing `debug.log` are untouched.

## Reproduced findings

Baseline frozen install used Node **22.23.5** and pinned pnpm **11.19.0**.
CI's exact `pnpm audit --audit-level=high --json` reports metadata counts of
**0 critical / 0 high / 2 moderate / 1 low / 0 info**. Its severity-filtered
advisories list is empty; a separate `pnpm audit --json` exposes all three
findings. A successful high-threshold audit is not evidence of zero findings.

All affected packages are **transitive**, not direct application dependencies.

| Package before → after     | Severity / advisory                                                                                  | Dependency paths and scope                                                                                                                                                                                                  | First patched version |
| -------------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| minimatch 11.0.8 → 11.0.10 | Low — [GHSA-3924-r96c-gp9w](https://github.com/advisories/GHSA-3924-r96c-gp9w), CVE-2026-141514      | Dev-only: eslint-config-next → typescript-eslint / parser / utils / type-utils → typescript-estree → minimatch; also import-plugin parser paths                                                                             | 11.0.10               |
| semver 7.8.5 → 7.8.6       | Moderate — [GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6), CVE-2026-137201 | Runtime dependency graph: next → sharp → semver. Also dev tooling: typescript-estree and eslint-import-resolver-typescript → is-bun-module → semver                                                                         | 7.8.6                 |
| semver 6.3.1 → 6.3.2       | Moderate — same GHSA/CVE                                                                             | Runtime dependency graph: next → styled-jsx → @babel/core → semver, including helper-compilation-targets. Also dev tooling: eslint-plugin-import, eslint-plugin-react, resolve → node-exports-info, and react-hooks → Babel | 6.3.2                 |

Runtime dependency-graph presence is not a claim that a user-controlled school
input reaches a vulnerable semver API. Full audit paths and machine-readable
before/after reports are retained in ignored local `reports/`.

## Smallest safe change

1. Tried normal compatible resolution first:
   `pnpm update minimatch semver --lockfile-only --depth Infinity --no-save`.
   Some semver consumers advanced to the patched releases, but Babel and
   TypeScript-ESLint peer-subtree entries remained old. The existing minimatch
   security pin continued to select 11.0.8.
2. Raised the established minimatch 11 security floor to **11.0.10** and added
   bounded same-major semver floors **6.3.2** and **7.8.6** in
   `pnpm-workspace.yaml`. Legacy minimatch 3 is unchanged. Remove the floors when
   normal parent resolution reliably selects the patched releases.
3. Regenerated the lockfile through pnpm, without hand-editing resolutions or
   integrity metadata. Only the three affected package versions and their
   graph references change. No owning direct dependency update is necessary.

Changed files: `pnpm-workspace.yaml`, `pnpm-lock.yaml`, and this record.
No package.json, application/Auth code, PKCE instrumentation, migrations, RLS,
Supabase/Vercel configuration, CI workflow, audit threshold or ignore list changes.
No force update, blanket audit fix, major upgrade, merge or recovery email.

## Verification

Post-change frozen install and supply-chain verification passed. Both CI's exact
audit command and the unfiltered audit report **zero at every severity**.
Changed-file formatting, lint, Next type generation, typecheck, all **259**
unit/contract tests, **14** CI safety guards, and production build passed under
Node 22.23.5/pnpm 11.19.0. Redacted Git-history secret scanning passed. An extra
directory scan flagged three untracked Next build-cache keys in `.next/cache`;
those generated files are ignored and excluded from the commit. No secret was
printed, no source finding was ignored and no scanner configuration was changed.
Exact-head GitHub CI must complete before owner merge review; the final PR/report
carries the run URL and tested commit.
Docker is unavailable locally, so isolated Supabase integration, migrations/replay,
tenant isolation, authorization, Redis, SMTP and clean E2E require GitHub CI.

This change does not authorize merging, pushing PR #14, changing its protected
Preview, Production deployment, Sprint 1 closure or Sprint 2.
