# S2-D2 invoice draft decisions

## Owner-approved B10–B12

- **B10.** One active draft per tenant, enrollment, academic year, currency,
  and canonical annual or term billing period. The billing date is not part
  of the uniqueness key. The enrollment and any term must belong to that
  tenant and year.
- **B11.** Reserve an occurrence independently of the draft slot. Its key
  includes tenant, canonical enrollment, stable fee definition, and canonical
  year or term occurrence. Rule versions, billing dates, currencies, and draft
  IDs do not affect the reservation key. Show eligible but reserved fees
  separately in previews.
- **B12.** Create idempotently. Edit, recalculate, move, and discard with a
  revision check. Revalidate eligibility and permissions on recalculation.
  Change the period and reservations in one transaction. Discard releases
  them while preserving snapshots and audit history. Mandatory fees cannot
  be omitted by client input. Issuance is outside S2-D2.

## Storage design

Store year and nullable term references on the draft, and derive a non-null
period key from both the period kind and the underlying academic identifier.
Use tenant-and-year composite foreign keys for the canonical enrollment and
term. Store fee snapshots independently from active reservation rows so an
atomic discard can release reservations without erasing financial evidence.

Draft slots use a partial unique index over active drafts. The reservation
table has its own unique constraint across enrollment, stable fee, and the
typed S2-D1 occurrence key (year or term). Draft creation and recalculation
must use the same transaction for revisions, recalculated snapshots, and
reservations. Treat uniqueness conflicts as safe, explicit application
outcomes and roll back any partial effects.

## B13 — Academic-year cadence integrity

The owner approved one cadence per tenant, stable fee definition, and academic
year across rule versions, scopes, categories, currencies, dates, and terms.
The existing stored values are once and term, with term representing the
owner's per_term cadence. A later academic year may establish a new cadence.

The database must enforce this independently of draft reservations. Releasing
a reservation or archiving a fee does not release its cadence lock. A rejected
write must preserve rule history, draft snapshots, reservations, and audit
history. The migration requires a historical compatibility check before
adding the constraint. Conflicting history requires owner review.

## B14 — Historical cadence quarantine

The development preflight found one mixed-cadence fee-year in the synthetic
S2-D1 validation fixture. The migration classifies all existing fee-years
without environment-specific identifiers or changes to historical versions.
Future hosted rollout must stop for owner review if its preflight detects any
additional conflicts beyond the approved fixture.

A private registry keyed by tenant, stable fee definition, and academic year
stores either the canonical cadence or a quarantine marker. A unique key and
transactional insertion serialize competing cadence assignments. Application
roles have no registry write access. Rule writes consult the registry before
mutation. Draft preview and save must use the same classification to block
mandatory conflicts and explain unavailable optional fees. Quarantine release
requires a future separately approved workflow.

## B15 — International currency readiness

S2-D1 allows XOF, USD, and EUR in the database check, server validator, and
fee editor. Its parser and formatter derive scale from the same fixed code
map, and the parser accepts at most two fractional digits. Keep these
entry points and validated behaviors in S2-D2.

Each draft and each financial source snapshot should retain the currency
code and minor-unit scale used at calculation time. Require line currency
and scale to match the draft, including during recalculation. Sum bigint
minor units only within that matching pair and use decimal strings at JSON
boundaries. Keep currency in the draft slot and outside the occurrence
reservation key. Use HALF-UP rounding on integer ratios.

In a separately authorized milestone, introduce a controlled, versioned
ISO 4217 catalog with code, minor-unit scale, effective dates, and availability.
A tenant currency table should enforce one primary and explicitly permitted
secondary currencies, with tenant-scoped administration and audit. Country,
locale, currency, and time zone stay independent settings. Provider support
will be a separate capability check. Future FX records need explicit source
and destination codes, timestamped rate provenance, and their own rounding
policy. No provider or FX behavior is required for draft invoices.

Migrate additively. Seed the three supported currencies at scales 0, 2, and 2,
compare legacy amounts and codes, and replace allowlists only after validated
references exist. Retain the original code and scale in historical snapshots.
A later catalog or tenant policy change cannot reinterpret old amounts or
release a fee occurrence. Unsupported or withdrawn currencies should remain
historically readable.

Regression coverage should preserve XOF/USD/EUR parsing, display and rounding,
and validate zero-, two-, and three-decimal cases before registry activation.
Also test excessive precision, amount bounds, scale mismatch, mixed-currency
rejection, cross-tenant currency permissions, historical snapshots after catalog
changes, and duplicate reservation denial across currencies.

## Integration continuation checklist

The independent frozen install, route generation, lint, typecheck and 12
billing unit tests passed at the server/UI integration checkpoint. The next
slice added billing category display and restores the current snapshot's
eligible optional selections and original adjustments when editing.
Typecheck, fresh disposable migration replay and the full disposable database
suite passed on that slice, including conflicting idempotency payload,
currency-change rejection, snapshot and audit assertions.

1. Independent PostgreSQL connections passed three genuinely overlapping cases
   on disposable loopback PostgreSQL: idempotent creation, competing annual
   occurrence reservations across billing periods, and recalculation versus
   stale discard. The resulting active draft, reservation, snapshot and audit
   counts matched expectations. A separate assertion verified three distinct term slots and occurrences plus duplicate-slot denial. The disposable SQL suite separately covers
   quarantine, permission revocation, tenant isolation and rollback.
2. Both draft concurrency and historical cadence upgrade are wired into the
   isolated CI workflow. Verify the modified workflow on the final PR head.
3. The four focused billing browser cases passed in FR and EN at 1280 px and
   312 px. They cover enrollment context, fee preview, keyboard activation,
   accessible labels, localized validation and reservation feedback, optional
   selection, adjustments, draft reopening, recalculation, confirmed discard
   and horizontal overflow.
4. The full disposable database suite passed with environment values exported by
   local Supabase status, including authenticated PostgREST HTTP 429 and
   atomicity assertions. Full-integration mode now checks for the local flags,
   loopback API URL and disposable key configuration before connecting.
5. Run the complete browser suite and all quality and security checks on the
   final PR head. Record the exact-head CI result before owner review. The full
   invoice milestone stays incomplete.

## B16 — Global Fee Precedence and Currency Integrity

- B1 precedence is global for a fee occurrence. For example, a USD student
  rule supersedes an overlapping XOF year default. The XOF preview shows the
  winning obligation, its exact USD amount and that it requires a USD draft.
  Saving and recalculating consume the same resolver. They neither substitute
  the XOF default nor convert currencies. The reservation remains unique across
  currencies. Other eligible fees in the selected currency can be drafted independently. Any matched equal-priority conflict fails closed, including a
  conflict at a lower matching scope.

## PR #25 draft reliability corrections

- The preview and immutable snapshot serialize individual money values as
  decimal strings. The saved total uses bigint arithmetic over lines with
  matching currency and scale. Percentages use basis points and round HALF UP.
- Enrollment and draft lists page independently in groups of 25. The editor
  retrieves only the selected draft revision, up to the existing 500-line
  bound, plus its enrollment, category and academic terms. An out-of-page
  enrollment can still be restored from a permitted draft. A refresh failure
  after a successful write asks the user to reopen the draft without retrying
  the mutation.
- The append-only review migration adds a service-only preview projection and
  retains the existing authorization and reservation constraints. Disposable
  SQL exercises the exact near-limit snapshot, cross-currency precedence,
  equal-priority ambiguity, and preservation of revision, reservation and audit
  after a rejected recalculation.
