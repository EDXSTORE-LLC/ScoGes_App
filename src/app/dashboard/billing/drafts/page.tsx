import Link from "next/link";
import { getRequestLocale } from "@/i18n/server";
import { tenantPermissionContext } from "@/lib/auth/tenant-permission";
import { InvoiceDraftEditor } from "@/modules/billing/draft-editor";
import {
  billingEnrollmentColumns,
  type BillingEnrollment,
} from "@/modules/billing/draft-read-model";

const pageSize = 25;

function pageNumber(value: string | string[] | undefined) {
  return typeof value === "string" && /^[1-9]\d{0,6}$/.test(value)
    ? Number(value)
    : 1;
}

type DraftListItem = {
  id: string;
  billing_date: string;
  currency: string;
  enrollments: { students: { code: string } | null } | null;
};

export default async function InvoiceDraftsPage({
  searchParams,
}: {
  searchParams: Promise<{ enrollments?: string; drafts?: string }>;
}) {
  const locale = await getRequestLocale();
  const fr = locale === "fr";
  const params = await searchParams;
  const enrollmentPage = pageNumber(params.enrollments);
  const draftPage = pageNumber(params.drafts);
  const ctx = await tenantPermissionContext("invoices.read");
  if (!ctx)
    return <p role="status">{fr ? "Accès refusé." : "Access denied."}</p>;
  const tenant = ctx.membership.tenantId;
  const [enrollments, drafts] = await Promise.all([
    ctx.client
      .from("enrollments")
      .select(billingEnrollmentColumns)
      .eq("tenant_id", tenant)
      .order("id")
      .range((enrollmentPage - 1) * pageSize, enrollmentPage * pageSize)
      .returns<BillingEnrollment[]>(),
    ctx.client
      .from("invoice_drafts")
      .select("id,billing_date,currency,enrollments(students(code))")
      .eq("tenant_id", tenant)
      .is("discarded_at", null)
      .order("created_at", { ascending: false })
      .order("id")
      .range((draftPage - 1) * pageSize, draftPage * pageSize)
      .returns<DraftListItem[]>(),
  ]);
  if (enrollments.error || drafts.error)
    return (
      <p role="status">
        {fr ? "Brouillons indisponibles." : "Drafts unavailable."}
      </p>
    );

  function pagination(
    kind: "enrollments" | "drafts",
    page: number,
    more: boolean,
  ) {
    const label =
      kind === "enrollments"
        ? fr
          ? "Pages des inscriptions"
          : "Enrollment pages"
        : fr
          ? "Pages des brouillons"
          : "Draft pages";
    const href = (next: number) => ({
      pathname: "/dashboard/billing/drafts",
      query: {
        locale,
        enrollments: String(kind === "enrollments" ? next : enrollmentPage),
        drafts: String(kind === "drafts" ? next : draftPage),
      },
    });
    return (
      <nav className="flex flex-wrap gap-3" aria-label={label}>
        {page > 1 && (
          <Link href={href(page - 1)}>{fr ? "Précédente" : "Previous"}</Link>
        )}
        {(page > 1 || more) && <span>Page {page}</span>}
        {more && <Link href={href(page + 1)}>{fr ? "Suivante" : "Next"}</Link>}
      </nav>
    );
  }

  return (
    <section className="grid min-w-0 gap-4">
      <h1 className="text-2xl font-bold">
        {fr ? "Brouillons de factures" : "Invoice drafts"}
      </h1>
      <InvoiceDraftEditor
        key={enrollmentPage + ":" + draftPage}
        locale={locale}
        enrollments={enrollments.data.slice(0, pageSize)}
        drafts={drafts.data
          .slice(0, pageSize)
          .map(({ enrollments, ...draft }) => ({
            ...draft,
            studentCode: enrollments?.students?.code ?? null,
          }))}
        enrollmentPagination={pagination(
          "enrollments",
          enrollmentPage,
          enrollments.data.length > pageSize,
        )}
        draftPagination={pagination(
          "drafts",
          draftPage,
          drafts.data.length > pageSize,
        )}
      />
    </section>
  );
}
