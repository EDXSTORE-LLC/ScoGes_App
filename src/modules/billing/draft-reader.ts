"use server";

import { z } from "zod";
import { tenantPermissionContext } from "@/lib/auth/tenant-permission";
import { sumDraftAmounts } from "./draft-money";
import { isDraftLineMinor } from "./draft-amount";
import {
  billingEnrollmentColumns,
  type BillingEnrollment,
} from "./draft-read-model";

const snapshotSchema = z.object({
  fee_id: z.uuid(),
  label_fr: z.string(),
  label_en: z.string(),
  total_minor: z.string().refine(isDraftLineMinor),
  currency: z.enum(["XOF", "USD", "EUR"]),
  minor_unit_scale: z.number().int(),
  adjustment_kind: z.enum(["fixed", "percent", "penalty"]).nullable(),
  adjustment_value: z.string().refine(isDraftLineMinor).nullable(),
  adjustment_reason: z.string().nullable(),
});

export async function loadInvoiceDraft(draftId: string) {
  if (!z.uuid().safeParse(draftId).success) return null;
  const ctx = await tenantPermissionContext("invoices.read");
  if (!ctx) return null;
  const tenant = ctx.membership.tenantId;
  const { data: draft, error } = await ctx.client
    .from("invoice_drafts")
    .select(
      "id,enrollment_id,year_id,term_id,billing_date,currency,minor_unit_scale,revision",
    )
    .eq("tenant_id", tenant)
    .eq("id", draftId)
    .is("discarded_at", null)
    .maybeSingle();
  if (error || !draft || !Number.isSafeInteger(draft.revision)) return null;
  const [enrollment, snapshots] = await Promise.all([
    ctx.client
      .from("enrollments")
      .select(billingEnrollmentColumns)
      .eq("tenant_id", tenant)
      .eq("id", draft.enrollment_id)
      .maybeSingle()
      .overrideTypes<BillingEnrollment>(),
    ctx.client
      .from("invoice_draft_lines")
      .select(
        "fee_id,label_fr,label_en,total_minor::text,currency,minor_unit_scale,adjustment_kind,adjustment_value::text,adjustment_reason",
      )
      .eq("tenant_id", tenant)
      .eq("draft_id", draft.id)
      .eq("snapshot_revision", draft.revision)
      .order("id")
      .limit(501),
  ]);
  const parsed = z
    .array(snapshotSchema)
    .min(1)
    .max(500)
    .safeParse(snapshots.data);
  if (
    enrollment.error ||
    !enrollment.data ||
    snapshots.error ||
    !parsed.success
  )
    return null;
  const totalMinor = sumDraftAmounts(
    draft.currency,
    draft.minor_unit_scale,
    parsed.data.map((line) => ({
      currency: line.currency,
      minorUnitScale: line.minor_unit_scale,
      amountMinor: BigInt(line.total_minor),
    })),
  ).toString();
  return {
    draft,
    snapshots: parsed.data,
    enrollment: enrollment.data,
    totalMinor,
  };
}

export async function loadInvoiceTerms(yearId: string) {
  if (!z.uuid().safeParse(yearId).success) return null;
  const ctx = await tenantPermissionContext("invoices.read");
  if (!ctx) return null;
  const { data, error } = await ctx.client
    .from("academic_terms")
    .select("id,name")
    .eq("tenant_id", ctx.membership.tenantId)
    .eq("year_id", yearId)
    .eq("status", "active")
    .order("starts_on")
    .order("id")
    .limit(501);
  return error || data.length > 500 ? null : data;
}
