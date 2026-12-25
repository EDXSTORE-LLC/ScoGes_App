"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { tenantPermissionContext } from "@/lib/auth/tenant-permission";
import { requestLimit } from "@/lib/security/request-limit";
import { isDraftLineMinor } from "./draft-amount";
import { createDraftTransactionClient } from "./draft-transactions";

const id = z.uuid();
const revision = z
  .number()
  .int()
  .positive()
  .max(Number.MAX_SAFE_INTEGER - 1);
const adjustment = z
  .object({
    kind: z.enum(["fixed", "percent", "penalty"]),
    value: z.string().regex(/^[1-9][0-9]{0,14}$/),
    reason: z.string().trim().min(1).max(500),
  })
  .strict();
const context = z.object({
  enrollment: id,
  year: id,
  term: id.nullable(),
  day: z.iso.date(),
  currency: z.enum(["XOF", "USD", "EUR"]),
});
const save = context.extend({
  optional: z.array(id).max(500),
  adjustments: z
    .record(id, adjustment)
    .refine((items) => Object.keys(items).length <= 500),
});
const inputSchema = z.discriminatedUnion("operation", [
  context
    .extend({ operation: z.literal("preview"), draft: id.nullable() })
    .strict(),
  save.extend({ operation: z.literal("create"), request: id }).strict(),
  save
    .extend({ operation: z.literal("recalculate"), draft: id, revision })
    .strict(),
  z.object({ operation: z.literal("discard"), draft: id, revision }).strict(),
]);

const statuses = [
  "available",
  "reserved",
  "quarantined",
  "term_required",
  "other_currency",
] as const;
const previewSchema = z
  .array(
    z.object({
      fee_id: id,
      rule_version_id: id,
      occurrence_key: z.string().nullable(),
      label_fr: z.string(),
      label_en: z.string(),
      amount_minor: z.string().refine(isDraftLineMinor),
      currency: z.enum(["XOF", "USD", "EUR"]),
      mandatory: z.boolean(),
      availability: z.enum(statuses),
    }),
  )
  .max(500);

function failure(code?: string, message?: string) {
  if (code === "42501") return "denied" as const;
  if (code === "40001") return "stale" as const;
  if (code === "23505") return "conflict" as const;
  if (message === "invoice_mandatory_cadence_quarantined")
    return "quarantined" as const;
  if (message === "invoice_term_required") return "termRequired" as const;
  if (message === "invoice_selection_unavailable")
    return "selectionUnavailable" as const;
  if (message === "invoice_fee_applicability_ambiguous")
    return "ambiguous" as const;
  if (message === "invoice_fee_preview_limit") return "previewLimit" as const;
  if (code === "23514") return "invalid" as const;
  return "unavailable" as const;
}

export async function executeInvoiceDraftAction(input: unknown) {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" } as const;
  const ctx = await tenantPermissionContext("invoices.manage");
  if (!ctx) return { ok: false, error: "denied" } as const;
  if ((await requestLimit("administration", ctx.user.id)) !== "allowed")
    return { ok: false, error: "unavailable" } as const;

  const client = createDraftTransactionClient();
  if (!client) return { ok: false, error: "unavailable" } as const;
  const data = parsed.data;
  const auth = {
    actor_id: ctx.user.id,
    target_tenant: ctx.membership.tenantId,
  };
  if (data.operation === "discard") {
    const { error } = await client.rpc("discard_invoice_draft", {
      ...auth,
      target_draft: data.draft,
      expected_revision: data.revision,
    });
    if (error)
      return { ok: false, error: failure(error.code, error.message) } as const;
    revalidatePath("/dashboard/billing/drafts");
    return { ok: true, draftId: data.draft } as const;
  }

  const args = {
    ...auth,
    target_enrollment: data.enrollment,
    target_year: data.year,
    target_term: data.term,
    billing_day: data.day,
    draft_currency: data.currency,
  };
  if (data.operation === "preview") {
    const result = await client.rpc("preview_invoice_draft_fees", {
      ...args,
      current_draft: data.draft,
    });
    if (result.error)
      return {
        ok: false,
        error: failure(result.error.code, result.error.message),
      } as const;
    const rows = previewSchema.safeParse(result.data);
    return rows.success
      ? ({ ok: true, lines: rows.data } as const)
      : ({ ok: false, error: "unavailable" } as const);
  }

  const result = await client.rpc("save_invoice_draft", {
    ...args,
    target_draft: data.operation === "recalculate" ? data.draft : null,
    expected_revision: data.operation === "recalculate" ? data.revision : null,
    request_key: data.operation === "create" ? data.request : null,
    optional_fees: data.optional,
    adjustments: data.adjustments,
  });
  if (result.error)
    return {
      ok: false,
      error: failure(result.error.code, result.error.message),
    } as const;
  const draftId = id.safeParse(result.data);
  if (!draftId.success) return { ok: false, error: "unavailable" } as const;
  revalidatePath("/dashboard/billing/drafts");
  return { ok: true, draftId: draftId.data } as const;
}
