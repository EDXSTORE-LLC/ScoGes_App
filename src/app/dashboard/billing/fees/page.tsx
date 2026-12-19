import Link from "next/link";
import type { Route } from "next";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { getRequestLocale } from "@/i18n/server";
import { tenantPermissionContext } from "@/lib/auth/tenant-permission";
import { hasPermission } from "@/modules/identity/permissions";
import {
  BillingForm,
  CategoryAssignmentForm,
  CodeForm,
  RuleForm,
  type Assignment,
  type FeeReferences,
} from "@/modules/billing/forms";
import { billingText } from "@/modules/billing/messages";
import { feeAmountText, type FeeCurrency } from "@/modules/billing/money";
import type { FeeScope } from "@/modules/billing/eligibility";

type Definition = {
  id: string;
  code: string;
  revision: number;
  archived_at: string | null;
};
type Rule = {
  id: string;
  label_fr: string;
  label_en: string;
  starts_on: string;
  ends_on: string;
  scope: FeeScope;
  scope_id: string;
  year_id: string;
  amount_minor: number;
  currency: FeeCurrency;
  mandatory: boolean;
  cadence: "once" | "term";
  revision: number;
};

const pageSize = 25;
const referencesLimit = 500;
const enrollmentLimit = 100;
const pageNumber = z.coerce.number().int().min(1).max(1000).catch(1);

export default async function FeeConfigurationPage({
  searchParams,
}: {
  searchParams: Promise<{
    fee?: string;
    page?: string;
    versions?: string;
    studentCode?: string;
  }>;
}) {
  const locale = await getRequestLocale();
  const t = (key: Parameters<typeof billingText>[1]) =>
    billingText(locale, key);
  const ctx = await tenantPermissionContext("fees.read");
  if (!ctx) return <p role="status">{t("denied")}</p>;

  const { client, membership } = ctx;
  const tenantId = membership.tenantId;
  const manage = hasPermission(membership.roles, "fees.manage");
  const query = await searchParams;
  const page = pageNumber.parse(query.page);
  const versions = pageNumber.parse(query.versions);
  const selectedId = z.uuid().safeParse(query.fee);
  const code = z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9_-]{0,39}$/)
    .safeParse(query.studentCode);
  const studentCode = code.success ? code.data : "";
  const url = (fee?: string, p = page, v = 1) =>
    `/dashboard/billing/fees?locale=${locale}&page=${p}${fee ? `&fee=${fee}&versions=${v}` : ""}${studentCode ? `&studentCode=${studentCode}` : ""}` as Route;
  const list = await client
    .from("fee_definitions")
    .select("id,code,revision,archived_at")
    .eq("tenant_id", tenantId)
    .order("code")
    .range((page - 1) * pageSize, page * pageSize)
    .returns<Definition[]>();
  if (list.error) return <p role="status">{t("unavailable")}</p>;

  const selected = selectedId.success
    ? await client
        .from("fee_definitions")
        .select("id,code,revision,archived_at")
        .eq("tenant_id", tenantId)
        .eq("id", selectedId.data)
        .maybeSingle<Definition>()
    : null;
  if (selected?.error) return <p role="status">{t("unavailable")}</p>;
  const fee = selected?.data;
  const rules = fee
    ? await client
        .from("fee_rule_versions")
        .select(
          "id,label_fr,label_en,starts_on,ends_on,scope,scope_id,year_id,amount_minor,currency,mandatory,cadence,revision",
        )
        .eq("tenant_id", tenantId)
        .eq("fee_id", fee.id)
        .order("starts_on", { ascending: false })
        .order("id")
        .range((versions - 1) * pageSize, versions * pageSize)
        .returns<Rule[]>()
    : null;
  if (rules?.error) return <p role="status">{t("unavailable")}</p>;

  const referenceTables = {
    year: "academic_years",
    program: "academic_programs",
    level: "academic_levels",
    class: "academic_classes",
    student: "students",
    category: "billing_categories",
    enrollment: "enrollments",
  } as const;
  const refs: FeeReferences = {
    year: [],
    program: [],
    level: [],
    class: [],
    student: [],
    category: [],
    enrollment: [],
  };
  let assignments: Assignment[] = [];
  if (manage || fee) {
    const tasks = await Promise.all(
      Object.entries(referenceTables).map(async ([key, table]) => {
        const kind = key as keyof FeeReferences;
        if (kind === "enrollment") {
          const enrollmentQuery = client
            .from(table)
            .select("id,students!inner(code,name),academic_years(code)")
            .eq("tenant_id", tenantId)
            .order("id")
            .limit(enrollmentLimit);
          if (studentCode) enrollmentQuery.eq("students.code", studentCode);
          const query = await enrollmentQuery.returns<
            {
              id: string;
              students: { code: string; name: string };
              academic_years: { code: string };
            }[]
          >();
          return {
            kind,
            error: query.error,
            options: query.data?.map((row) => ({
              id: row.id,
              label: `${row.students?.code ?? ""} · ${row.students?.name ?? ""} · ${row.academic_years?.code ?? ""}`,
            })),
          };
        }
        const labelColumn = kind === "category" ? `label_${locale}` : "name";
        const referenceQuery = client
          .from(table)
          .select(`id,code,${labelColumn}`)
          .eq("tenant_id", tenantId)
          .order("code")
          .order("id")
          .limit(referencesLimit);
        if (kind === "student" && studentCode)
          referenceQuery.eq("code", studentCode);
        const query =
          await referenceQuery.returns<Array<Record<string, string>>>();
        return {
          kind,
          error: query.error,
          options: query.data?.map((row) => ({
            id: row.id,
            label: `${row.code} · ${row[labelColumn]}`,
          })),
        };
      }),
    );
    if (tasks.some((task) => task.error))
      return <p role="status">{t("unavailable")}</p>;
    for (const task of tasks) refs[task.kind] = task.options ?? [];
    if (manage && refs.enrollment.length) {
      const current = await client
        .from("enrollment_billing_categories")
        .select("id,enrollment_id,category_id,revision")
        .eq("tenant_id", tenantId)
        .in(
          "enrollment_id",
          refs.enrollment.map((row) => row.id),
        )
        .returns<Assignment[]>();
      if (current.error) return <p role="status">{t("unavailable")}</p>;
      assignments = current.data;
    }
  }

  const archive = fee && manage && !fee.archived_at;
  const section =
    "grid min-w-0 gap-4 rounded-md border border-[var(--border)] bg-white p-4";
  return (
    <div className="grid gap-5">
      <h1 className="text-2xl font-bold">{t("title")}</h1>
      {manage && (
        <form method="get" className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="locale" value={locale} />
          {fee && <input type="hidden" name="fee" value={fee.id} />}
          <FormField
            label={t("studentCode")}
            name="studentCode"
            defaultValue={studentCode}
            maxLength={40}
          />
          <Button type="submit" variant="secondary">
            {t("findStudent")}
          </Button>
        </form>
      )}
      <section className={section}>
        <h2 className="text-lg font-semibold">{t("definitions")}</h2>
        {list.data.length === 0 && <p>{t("empty")}</p>}
        <ul className="grid gap-2">
          {list.data.slice(0, pageSize).map((item) => (
            <li key={item.id}>
              <Link href={url(item.id)} className="underline">
                {item.code}
              </Link>
              {item.archived_at && <span> · {t("archived")}</span>}
            </li>
          ))}
        </ul>
        <div className="flex gap-4">
          {page > 1 && (
            <Link href={url(fee?.id, page - 1)}>{t("previous")}</Link>
          )}
          {list.data.length > pageSize && (
            <Link href={url(fee?.id, page + 1)}>{t("next")}</Link>
          )}
        </div>
        {manage && (
          <details>
            <summary>{t("create")}</summary>
            <CodeForm locale={locale} tenantId={tenantId} />
          </details>
        )}
      </section>
      {query.fee && !fee && <p role="status">{t("denied")}</p>}
      {fee && (
        <section className={section}>
          <h2 className="text-lg font-semibold">
            {fee.code}
            {fee.archived_at && ` · ${t("archived")}`}
          </h2>
          {!rules?.data?.length && <p>{t("noRules")}</p>}
          {archive && (
            <details>
              <summary>{t("rule")}</summary>
              <RuleForm
                locale={locale}
                tenantId={tenantId}
                feeId={fee.id}
                refs={refs}
              />
            </details>
          )}
          <ul className="grid gap-3">
            {rules?.data?.slice(0, pageSize).map((rule) => (
              <li key={rule.id} className="grid gap-2 border-t pt-3">
                <p className="font-semibold">
                  {locale === "fr" ? rule.label_fr : rule.label_en}
                </p>
                <p>
                  {feeAmountText(
                    String(rule.amount_minor),
                    rule.currency,
                    locale,
                  )}{" "}
                  {rule.currency} · {t(rule.cadence)} ·{" "}
                  {t(rule.mandatory ? "mandatory" : "optional")}
                </p>
                <p>
                  {rule.starts_on} → {rule.ends_on} · {t(rule.scope)}{" "}
                  {
                    refs[rule.scope].find((ref) => ref.id === rule.scope_id)
                      ?.label
                  }
                </p>
                {archive && (
                  <details>
                    <summary>{t("shorten")}</summary>
                    <BillingForm
                      locale={locale}
                      tenantId={tenantId}
                      operation="shorten"
                    >
                      <input type="hidden" name="id" value={rule.id} />
                      <input
                        type="hidden"
                        name="revision"
                        value={rule.revision}
                      />
                      <FormField
                        name="ends_on"
                        type="date"
                        label={t("ends")}
                        required
                      />
                    </BillingForm>
                  </details>
                )}
              </li>
            ))}
          </ul>
          <div className="flex gap-4">
            {versions > 1 && (
              <Link href={url(fee.id, page, versions - 1)}>
                {t("previous")}
              </Link>
            )}
            {(rules?.data?.length ?? 0) > pageSize && (
              <Link href={url(fee.id, page, versions + 1)}>{t("next")}</Link>
            )}
          </div>
          {archive && (
            <BillingForm
              locale={locale}
              tenantId={tenantId}
              operation="archive"
              button={t("archive")}
            >
              <input type="hidden" name="id" value={fee.id} />
              <input type="hidden" name="revision" value={fee.revision} />
            </BillingForm>
          )}
        </section>
      )}
      {manage && (
        <section className={section}>
          <details>
            <summary>{t("categoryCreate")}</summary>
            <CodeForm locale={locale} tenantId={tenantId} category />
          </details>
          {refs.enrollment.length > 0 && refs.category.length > 0 && (
            <details>
              <summary>{t("categoryAssign")}</summary>
              <CategoryAssignmentForm
                locale={locale}
                tenantId={tenantId}
                refs={refs}
                assignments={assignments}
              />
            </details>
          )}
        </section>
      )}
    </div>
  );
}
