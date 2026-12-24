# Sprint 2 · S2-D1 fee configuration

S2-D1 delivers tenant-admin fee configuration in French and English. Sprint 1
evidence and release gates still apply. Invoice drafts, billing previews,
discounts or penalties applied to charges, invoice issuance, installments and
payments belong to later authorized slices.

- Fee codes and rule identities are stable. A rule version stores both labels,
  ISO currency, integer minor units, mandatory/optional status, cadence, one
  selector and an inclusive effective window within the academic year. One
  optional category assignment exists per canonical enrollment. Separate fee
  codes model optional services.
- The eligibility primitive accepts explicit year, billing date, resolved
  enrollment selectors, term and optional selections. Ranking is student,
  class, category, level, program, then year. A single-term occurrence requires
  the caller to supply a term validated for that year and date. The primitive
  makes no authorization or historical enrollment assumptions.
- Initial supported currencies are XOF, USD and EUR. Decimal input is parsed
  directly to bigint minor units, with a safe JSON transport bound. HALF-UP
  is available for future percentage calculations. Invalid precision is rejected.
- Amounts, labels, cadence and scope cannot be modified on existing versions.
  An administrator may shorten an effective end date prospectively and append a
  new, non-overlapping version. Backdated writes are disabled until an explicit
  permission and mandatory reason workflow is implemented. Archive is irreversible
  through this UI and retains existing version rows and audit history.
- Fee tables use tenant-composite references, RLS, separate read and manage
  permissions, restricted column privileges and compare-and-swap revisions.
  Both permissions are seeded only for tenant administrators. Authorized direct
  API writes face the same constraints and audit trigger as the UI. The private
  audit trigger can append events and has no API execute grant.
- CI installs all migrations on a fresh disposable database and separately
  applies the fee migration over a populated Sprint 1 fixture. Database tests
  exercise tenant isolation, revocation, version and archive invariants. Browser
  tests exercise the fee editor at phone width. Those implementation checks preceded the controlled development rollout.

## S2-D1 owner-accepted development closure

S2-D1: **DONE**. Owner acceptance: **APPROVED**.

S2-D1 HOSTED DEV VALIDATION PASSED — OWNER ACCEPTED

The owner accepted the combined controlled development Preview and disposable
integration evidence. All hosted records and identities used synthetic data.
Production remains untouched. S2-D2 awaits separate owner authorization.

| Acceptance evidence                                    | Result                                      |
| ------------------------------------------------------ | ------------------------------------------- |
| Hosted French and English fee workflows                | PASS                                        |
| XOF/USD/EUR currency precision                         | PASS                                        |
| Fee version history and overlap protection             | PASS                                        |
| Billing category assignment and clearing               | PASS                                        |
| Cashier hosted financial-write denial                  | PASS                                        |
| Registrar hosted financial-write denial                | PASS                                        |
| Tenant B hosted cross-tenant read isolation            | PASS                                        |
| Unknown-versus-foreign safe response                   | PASS                                        |
| Authenticated disposable cross-tenant update isolation | PASS                                        |
| Tenant A target unchanged after attempted update       | PASS                                        |
| Successful Tenant B fee mutation audit events          | 0                                           |
| Empty mutation response / leakage check                | PASS                                        |
| Development Security Advisor                           | No new or materially changed S2-D1 findings |
| Real student data                                      | Not used                                    |
| Production                                             | Untouched                                   |

### Permanent regression coverage

supabase/tests/sprint_2_fees.sql retains
"Authenticated cross-tenant update returns no foreign data and has no effects."
Exactly one update targets the synthetic Tenant A fee with role authenticated
and Tenant B JWT identity. The same fee-table RLS used by application writes
returns zero updated rows and an empty RETURNING result. Privileged inspection
compares the complete target row against its snapshot and verifies zero
successful Tenant B fee mutation audit events. The transaction rolls back.

The focused transactional Node runner executed tenant_isolation.sql,
sprint_1.sql and sprint_2_fees.sql: PASS. The complete database runner,
node scripts/test-database.mjs (invoked by pnpm test:db), passed under Node
22.24.0 with disposable loopback configuration and enforced integration.
It includes migration order/replay, authorization, HTTP quota atomicity
and concurrency assertions. The closure commit requires its own validation
and protected PR checks before merge.

DIRECT HOSTED MUTATION NOT EXECUTED — EQUIVALENT AUTHENTICATED DISPOSABLE INTEGRATION TEST PASSED

Direct cross-tenant write was not submitted against the shared hosted Preview; equivalent authenticated write isolation was proven in disposable integration testing.

### Retained release gates and fixtures

Eight authenticated SECURITY DEFINER warnings remain intentional development
residuals protected by explicit ACLs and internal authorization. Leaked-password
protection remains a pilot/Production gate when unavailable on the current
plan. The two app_private RLS-with-no-policy informational findings require
no S2-D1 change. Production deployment, real-data/public pilot, applicable
backup/PITR evidence, monitoring/operational readiness and paid-plan security
controls retain their separate release gates.

The existing hosted synthetic fixtures are retained for traceability.
Disposable integration fixtures are rolled back and local containers stopped.
This closure adds no migration and authorizes no S2-D2 implementation.
