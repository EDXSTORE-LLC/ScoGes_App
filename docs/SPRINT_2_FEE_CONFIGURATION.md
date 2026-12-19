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
  tests exercise the fee editor at phone width. No hosted rollout is included.
