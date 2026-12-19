# Sprint 1 development closure — 2026-12-19

Sprint 1 meets its development-only closure criteria. The owner authorized the
closure tracker transition through a dedicated pull request. Sprint 2 remains
planned and requires separate authorization.

## Engineering evidence

| Check                                                    | Result | Evidence                                                                                                                                                                               |
| -------------------------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Academic references, students, guardians and enrollments | Pass   | [Implementation record](SPRINT_1_IMPLEMENTATION.md) and [merged PR #13](https://github.com/EDXSTORE-LLC/ScoGes_App/pull/13)                                                            |
| Tenant isolation and authorization                       | Pass   | Disposable migration replay, database isolation and authorization tests, and negative browser authorization for disallowed and cross-tenant paths                                      |
| Academic-year editing, historical and future years       | Pass   | [Merged PR #19](https://github.com/EDXSTORE-LLC/ScoGes_App/pull/19) and [CI #134](https://github.com/EDXSTORE-LLC/ScoGes_App/actions/runs/50018746551)                                 |
| Multiple guardians and guardian lifecycle                | Pass   | PR #19 covers multiple links, guardian archiving and immutable code integrity                                                                                                          |
| Enrollment history                                       | Pass   | Canonical student-year enrollment and auditable assignment/status transitions in the Sprint 1 implementation and disposable suite                                                      |
| CSV/XLSX imports                                         | Pass   | Validation, dry run and row errors, tenant isolation, expiry and stale-preview rejection, tamper and replay protections, and audit evidence in the implementation and disposable suite |

## Hosted acceptance

- **English recovery passed.** The protected Preview reset completed, the new
  password signed in, the previous password was rejected and the used link was
  rejected. Durable recovery hardening was merged in
  [PR #18](https://github.com/EDXSTORE-LLC/ScoGes_App/pull/18).
- **French invitation passed.** The French synthetic registrar reached the
  French dashboard for `Synthetic Sprint 1 Validation`. The roster showed
  exactly one active membership for the account with role `Scolarité` (`registrar`).
- **French recovery passed.** The baseline reset worked and allowed sign-in with
  the new password, but displayed an incorrect service-unavailable message.
  On the protected [PR #20 Preview](https://vercel.com/edx-media-studios-projects/sco-ges-app/Cq2xipPxwQGRqNTEsneC4rd7tvso),
  reviewed head `76aed14d921d239a376d132e23c871c3ab088db1` displayed
  **Mot de passe modifié** after the change and did not show the earlier error.
  The new password opened the expected French dashboard, the previous password
  and consumed recovery link were rejected, and no duplicate email was sent.

[PR #20](https://github.com/EDXSTORE-LLC/ScoGes_App/pull/20) merged as
`9bbaccbd06b456fe69d70cbb68eae0b26e804fb4`.
[Post-merge CI #138](https://github.com/EDXSTORE-LLC/ScoGes_App/actions/runs/50420380702) passed
Quality and security, Isolated integration and browser tests, Required validation,
dependency audit and the Git secret scan. Production was untouched.

## Supabase Security Advisor

Source: owner-provided export for development project `jlaufrjmjjheisdqkkao`,
observed at `2026-12-17T11:56:39.244Z`. Totals: 0 errors, 9 warnings, 2
informational findings. This is development-only security sign-off for the
listed findings.

The owner accepts the following eight
`authenticated_security_definer_function_executable` warnings as intentional
development-only residuals:

| RPC                                                                      | Authorization boundary                                                       |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `public.accept_tenant_invitation(text)`                                  | Confirmed caller and matching, valid invitation                              |
| `public.administer_tenant_membership(uuid,uuid,timestamptz,text[],text)` | Tenant administration permission, protected roles and membership state       |
| `public.commit_school_import(uuid,text,uuid,timestamptz,jsonb)`          | Tenant and import permissions, actor-bound replay, expiry and row validation |
| `public.create_tenant_with_admin(text,text,text,text,text,text,uuid)`    | Verified caller identity and guarded tenant onboarding                       |
| `public.current_user_has_permission(uuid,text)`                          | Effective permission for the current caller in the target tenant             |
| `public.issue_tenant_invitation(uuid,text,text)`                         | Invitation permission, target tenant, allowable role and quota controls      |
| `public.save_school_record(uuid,text,uuid,bigint,jsonb)`                 | Scoped authorization, typed input, expected revision and record invariants   |
| `public.update_tenant_settings(uuid,timestamptz,text,text,text,text)`    | Tenant settings permission, validation and stale-write protection            |

The prior hosted ACL review recorded no PUBLIC or anonymous EXECUTE grants on
these RPCs. Merged-main CI #134 (run 50018746551) passed disposable tenant isolation
and authorization checks. The latest export identifies authenticated exposure and
does not itself remeasure ACLs. Preserve authorization guards, grants, execution
mode and Advisor visibility.

The `auth_leaked_password_protection` warning is a **PILOT/PRODUCTION GATE**.
The Free development plan limitation does not block development-only closure.
Retain the strong password policy. A plan purchase or upgrade requires owner approval.

**INFORMATIONAL / NO ACTION:** RLS Enabled No Policy on
`app_private.rpc_write_windows` and `app_private.school_import_runs`. These are
private bookkeeping tables. Preserve their existing access boundaries.

## Future release gates

- **Production deployment** requires separate owner approval and release evidence.
- **Public or real-data pilot** requires separate owner approval and pilot readiness.
- **Backup and PITR** require release-tier-appropriate backup coverage and tested
  restoration evidence before real data is introduced.
- **Production monitoring and operational readiness** require verification of
  alerting, ownership and incident response.
- **Paid-plan security controls**, including leaked-password protection where
  required, remain open for pilot/Production. Plan changes require owner approval.

No development-only Sprint 1 blocker remains. These release gates stay open.
