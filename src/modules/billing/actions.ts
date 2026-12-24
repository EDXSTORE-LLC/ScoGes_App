"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getLocale } from "@/i18n/messages";
import { requestLimit } from "@/lib/security/request-limit";
import { tenantPermissionContext } from "@/lib/auth/tenant-permission";
import { feeCadences, feeScopes } from "./eligibility";
import { parseFeeAmount } from "./money";
import { billingText, type BillingState } from "./messages";

const id = z.uuid();
const code = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9_-]{0,39}$/);
const revision = z.coerce
  .number()
  .int()
  .positive()
  .max(Number.MAX_SAFE_INTEGER - 1);
const labels = {
  label_fr: z.string().trim().min(1).max(120),
  label_en: z.string().trim().min(1).max(120),
};

const mutation = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("create"), code }),
  z.object({ operation: z.literal("category"), code, ...labels }),
  z.object({
    operation: z.literal("assign"),
    enrollment_id: id,
    category_id: z.union([id, z.literal("none")]),
    id: id.optional(),
    revision: revision.optional(),
  }),
  z.object({ operation: z.literal("archive"), id, revision }),
  z.object({
    operation: z.literal("shorten"),
    id,
    revision,
    ends_on: z.iso.date(),
  }),
  z.object({
    operation: z.literal("rule"),
    fee_id: id,
    year_id: id,
    scope: z.enum(feeScopes),
    target: z.union([id, z.literal("")]),
    starts_on: z.iso.date(),
    ends_on: z.iso.date(),
    amount: z.string().max(24),
    currency: z.enum(["XOF", "USD", "EUR"]),
    mandatory: z.enum(["true", "false"]),
    cadence: z.enum(feeCadences),
    ...labels,
  }),
]);

export async function saveBillingAction(
  _: BillingState,
  form: FormData,
): Promise<BillingState> {
  const locale = getLocale(String(form.get("locale") ?? "fr"));
  const fail = (
    key:
      | "invalid"
      | "denied"
      | "conflict"
      | "stale"
      | "unavailable"
      | "cadenceLocked"
      | "cadenceQuarantined",
  ) => ({ ok: false, message: billingText(locale, key) });
  const contextTenant = id.safeParse(form.get("contextTenant"));
  const parsed = mutation.safeParse(Object.fromEntries(form));
  if (!contextTenant.success || !parsed.success) {
    console.warn("Fee configuration validation failed", {
      fields: parsed.success
        ? ["contextTenant"]
        : parsed.error.issues.map((issue) =>
            String(issue.path[0] ?? "operation"),
          ),
    });
    return fail("invalid");
  }

  const ctx = await tenantPermissionContext("fees.manage", contextTenant.data);
  if (!ctx) return fail("denied");
  if ((await requestLimit("administration", ctx.user.id)) !== "allowed")
    return fail("unavailable");

  const tenant_id = ctx.membership.tenantId;
  const { client } = ctx;
  const { data } = parsed;
  let result;
  switch (data.operation) {
    case "create":
      result = await client
        .from("fee_definitions")
        .insert({ tenant_id, code: data.code });
      break;
    case "category":
      result = await client.from("billing_categories").insert({
        tenant_id,
        code: data.code,
        label_fr: data.label_fr,
        label_en: data.label_en,
      });
      break;
    case "assign": {
      if (
        Boolean(data.id) !== Boolean(data.revision) ||
        (!data.id && data.category_id === "none")
      )
        return fail("invalid");
      const categoryId = data.category_id === "none" ? null : data.category_id;
      result =
        data.id && data.revision
          ? await client
              .from("enrollment_billing_categories")
              .update({
                category_id: categoryId,
                revision: data.revision + 1,
              })
              .eq("tenant_id", tenant_id)
              .eq("id", data.id)
              .eq("enrollment_id", data.enrollment_id)
              .select("id")
              .maybeSingle()
          : await client.from("enrollment_billing_categories").insert({
              tenant_id,
              enrollment_id: data.enrollment_id,
              category_id: categoryId,
            });
      if (data.id && !result.error && !result.data) return fail("denied");
      break;
    }
    case "archive":
      result = await client
        .from("fee_definitions")
        .update({
          archived_at: new Date().toISOString(),
          revision: data.revision + 1,
        })
        .eq("tenant_id", tenant_id)
        .eq("id", data.id)
        .select("id")
        .maybeSingle();
      if (!result.error && !result.data) return fail("denied");
      break;
    case "shorten":
      result = await client
        .from("fee_rule_versions")
        .update({ ends_on: data.ends_on, revision: data.revision + 1 })
        .eq("tenant_id", tenant_id)
        .eq("id", data.id)
        .select("id")
        .maybeSingle();
      if (!result.error && !result.data) return fail("denied");
      break;
    case "rule": {
      const amount = parseFeeAmount(data.amount, data.currency);
      if (amount === null) return fail("invalid");
      if (
        data.starts_on > data.ends_on ||
        (data.scope === "year") === Boolean(data.target)
      ) {
        console.warn("Fee rule dates or applicability failed validation");
        return fail("invalid");
      }
      result = await client.from("fee_rule_versions").insert({
        tenant_id,
        fee_id: data.fee_id,
        year_id: data.year_id,
        ...(data.scope === "year" ? {} : { [`${data.scope}_id`]: data.target }),
        amount_minor: amount.toString(),
        currency: data.currency,
        starts_on: data.starts_on,
        ends_on: data.ends_on,
        cadence: data.cadence,
        mandatory: data.mandatory === "true",
        label_fr: data.label_fr,
        label_en: data.label_en,
      });
      break;
    }
  }
  if (result.error) {
    const code = result.error.code;
    if (code === "23505" || code === "23P01") return fail("conflict");
    if (code === "40001") return fail("stale");
    if (
      ["42501", "23503"].includes(code) ||
      result.error.message === "invalid_fee_reference"
    )
      return fail("denied");
    if (code === "23514") {
      if (result.error.message === "fee_year_cadence_locked")
        return fail("cadenceLocked");
      if (result.error.message === "fee_year_cadence_quarantined")
        return fail("cadenceQuarantined");
      console.warn("Fee configuration constraint rejected write", {
        operation: data.operation,
      });
      return fail("invalid");
    }
    console.warn("Fee configuration write failed", {
      operation: data.operation,
      category: /^[A-Z0-9]{5}$/.test(code) ? code : "unknown",
    });
    return fail("unavailable");
  }
  revalidatePath("/dashboard/billing/fees");
  return { ok: true, message: billingText(locale, "saved") };
}
