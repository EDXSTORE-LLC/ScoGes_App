import { getRequestLocale } from "@/i18n/server";
import { tenantPermissionContext } from "@/lib/auth/tenant-permission";
import { InvoiceDraftEditor } from "@/modules/billing/draft-editor";

type Enrollment = {
  id: string;
  year_id: string;
  students: { code: string; name: string } | null;
  academic_years: { name: string } | null;
};

export default async function InvoiceDraftsPage() {
  const locale = await getRequestLocale();
  const fr = locale === "fr";
  const ctx = await tenantPermissionContext("invoices.read");
  if (!ctx)
    return <p role="status">{fr ? "Accès refusé." : "Access denied."}</p>;
  const tenant = ctx.membership.tenantId;
  const [enrollments, terms, drafts, categories] = await Promise.all([
    ctx.client
      .from("enrollments")
      .select("id,year_id,students(code,name),academic_years(name)")
      .eq("tenant_id", tenant)
      .order("id")
      .limit(100)
      .returns<Enrollment[]>(),
    ctx.client
      .from("academic_terms")
      .select("id,year_id,name")
      .eq("tenant_id", tenant)
      .eq("status", "active")
      .order("starts_on")
      .limit(500),
    ctx.client
      .from("invoice_drafts")
      .select("id,enrollment_id,year_id,term_id,billing_date,currency,revision")
      .eq("tenant_id", tenant)
      .is("discarded_at", null)
      .order("created_at", { ascending: false })
      .limit(100),
    ctx.client
      .from("enrollment_billing_categories")
      .select("enrollment_id,billing_categories(label_fr,label_en)")
      .eq("tenant_id", tenant)
      .limit(500)
      .returns<
        {
          enrollment_id: string;
          billing_categories: { label_fr: string; label_en: string } | null;
        }[]
      >(),
  ]);
  if (enrollments.error || terms.error || drafts.error || categories.error)
    return (
      <p role="status">
        {fr ? "Brouillons indisponibles." : "Drafts unavailable."}
      </p>
    );

  const draftLines = drafts.data.length
    ? await ctx.client
        .from("invoice_draft_lines")
        .select(
          "draft_id,snapshot_revision,fee_id,label_fr,label_en,total_minor,adjustment_kind,adjustment_value,adjustment_reason",
        )
        .eq("tenant_id", tenant)
        .in(
          "draft_id",
          drafts.data.map(({ id }) => id),
        )
        .order("snapshot_revision", { ascending: false })
        .limit(500)
    : { data: [], error: null };

  if (draftLines.error)
    return (
      <p role="status">
        {fr ? "Lignes indisponibles." : "Draft lines unavailable."}
      </p>
    );

  return (
    <section className="grid min-w-0 gap-4">
      <h1 className="text-2xl font-bold">
        {fr ? "Brouillons de factures" : "Invoice drafts"}
      </h1>
      <InvoiceDraftEditor
        locale={locale}
        enrollments={enrollments.data}
        terms={terms.data}
        categories={categories.data}
        drafts={drafts.data}
        snapshots={draftLines.data ?? []}
      />
    </section>
  );
}
