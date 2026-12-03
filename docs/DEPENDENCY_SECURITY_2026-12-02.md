# Dependency security remediation — 2026-12-02

## Scope and baseline

Owner-authorized dependency remediation only, separate from recovery diagnostics.
Branch `fix/dependency-audit-2026-12` starts at clean `origin/main`
`e161163edae9d3197e69b2179a476c4c10718b50` in an isolated worktree. No PR #14
commit or callback change is included. The original worktree and its uncommitted
`debug.log` are preserved. PR #14 remains Draft and unmerged.

Validation uses Node 22.23.5 (official Windows archive checked against Node's SHA256
manifest) and the repository's pinned pnpm 11.19.0. No system runtime or package
manager setting is changed. Baseline `pnpm install --frozen-lockfile` passed,
including the existing supply-chain verification. Both CI's
`pnpm audit --audit-level=high --json` and full `pnpm audit --json` reproduced
**1 critical / 1 high / 2 moderate**, zero low/info, before dependency edits.

## Findings and dispositions

All four findings are **transitive, dev-only** in the current dependency graph.
They remain security-relevant in developer/CI tooling; dev-only is not an exemption.
The production importer/dependency versions and application runtime are unchanged.

| Package/version before | Severity / advisory                                                                                                | Representative dependency path                                                | First patched version | Disposition                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------ |
| cross-spawn 7.0.6      | Critical — [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m)                                | eslint → cross-spawn (also eslint-config-next tooling paths)                  | 7.1.0                 | Resolved to 7.1.2 through normal resolution within ESLint's existing `^7.0.6` range. |
| minimatch 11.0.5       | High — [GHSA-cf2h-pxjq-68xw](https://github.com/advisories/GHSA-cf2h-pxjq-68xw)                                    | eslint-config-next → typescript-eslint/parser → typescript-estree → minimatch | 11.0.7                | Resolved to 11.0.8.                                                                  |
| minimatch 11.0.5       | Moderate — [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4), incorrect literal escaping    | Same TypeScript ESLint tooling paths                                          | 11.0.8                | Resolved by the same 11.0.8 patch; not deferred or suppressed.                       |
| minimatch 11.0.5       | Moderate — [GHSA-hqmv-qgp3-jx75](https://github.com/advisories/GHSA-hqmv-qgp3-jx75), global cache memory retention | Same TypeScript ESLint tooling paths                                          | 11.0.8                | Resolved by the same 11.0.8 patch; not deferred or suppressed.                       |

Full audit path lists and machine-readable before/after reports are retained in
ignored local `reports/`; no credentials are included. The two moderate findings
require 11.0.8, so stopping at the high advisory's 11.0.7 floor would be insufficient.

## Smallest change

- Normal targeted lockfile refresh (`pnpm update cross-spawn minimatch
--lockfile-only --depth Infinity --no-save`) updated cross-spawn only. A second
  minimatch-only refresh at depth 100 also retained 11.0.5.
- Registry and installed parent metadata confirm typescript-estree 8.73.0 allows
  `minimatch ^11.0.1`. No direct dev/runtime upgrade is required.
- Add the established workspace-style bounded override
  `minimatch@>=11.0.0 <11.0.8: 11.0.8` because normal targeted resolution did not
  advance the affected entry. It excludes callable legacy minimatch 3.1.5, which
  remains unchanged. Remove when normal parent resolution reliably meets the floor.
- Regenerate the lockfile with pnpm. No hand-edited resolution/integrity entries,
  audit exemptions, forced updates, untrusted sources or new dependencies.
- Existing minimatch child dependencies remain identical. No direct package,
  package.json, runtime version, migration, RLS, Auth, Vercel setting, business
  behavior, lint rule, CI workflow or audit threshold changes.

## Verification checkpoint

Full post-change audit: **0 critical / 0 high / 0 moderate / 0 low / 0 info**.
Post-change frozen installation and supply-chain checks passed. ESLint covered the
same 162 files, with identical effective page configuration/rules and zero errors.
All 14 CI safety guards, 259 unit/contract tests, Next type generation, typecheck, production build, and changed-file formatting passed locally. Final full isolated CI results
must be checked for the exact candidate commit; do not substitute historical CI.

The separate PR description and final owner report carry the exact candidate SHA
and CI run URL after execution. Nothing in this document authorizes merge, PR #14
changes, another recovery email, Production, Sprint 1 closure or Sprint 2.
