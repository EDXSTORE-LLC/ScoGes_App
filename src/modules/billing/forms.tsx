"use client";

import { useActionState, useId, useState, type ReactNode } from "react";
import { ActionMessage } from "@/components/shared/action-message";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import type { Locale } from "@/types/foundation";
import { saveBillingAction } from "./actions";
import { feeScopes, type FeeScope } from "./eligibility";
import { billingText } from "./messages";

type Option = { id: string; label: string };
export type FeeReferences = Record<FeeScope, Option[]> & {
  enrollment: Option[];
};
export type Assignment = {
  id: string;
  enrollment_id: string;
  category_id: string | null;
  revision: number;
};
type FormContext = { locale: Locale; tenantId: string };
type Props = FormContext & {
  operation: string;
  children?: ReactNode;
  button?: string;
};
const inputStyle =
  "min-h-11 min-w-0 rounded-md border border-[var(--border)] bg-white px-3 text-base";

export function BillingForm({
  locale,
  tenantId,
  operation,
  children,
  button,
}: Props) {
  const [state, action, pending] = useActionState(saveBillingAction, {
    ok: false,
  });
  return (
    <form action={action} className="grid min-w-0 gap-3">
      <input type="hidden" name="operation" value={operation} />
      <input type="hidden" name="contextTenant" value={tenantId} />
      <input type="hidden" name="locale" value={locale} />
      {children}
      <ActionMessage ok={state.ok} message={state.message} />
      <Button type="submit" disabled={pending} className="justify-self-start">
        {pending
          ? billingText(locale, "pending")
          : (button ?? billingText(locale, "save"))}
      </Button>
    </form>
  );
}

function Select({
  name,
  label,
  options,
  locale,
  onChange,
  value,
}: {
  name: string;
  label: string;
  options: Option[];
  locale: Locale;
  value?: string;
  onChange?: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="grid min-w-0 gap-2 text-sm font-medium">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        name={name}
        className={inputStyle}
        required
        value={value}
        onChange={onChange ? (e) => onChange(e.target.value) : undefined}
      >
        <option value="">{billingText(locale, "choose")}</option>
        {options.map(({ id, label }) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
    </div>
  );
}

function Labels({ locale }: { locale: Locale }) {
  return (
    <>
      <FormField
        name="label_fr"
        label={billingText(locale, "labelFr")}
        required
        maxLength={120}
      />
      <FormField
        name="label_en"
        label={billingText(locale, "labelEn")}
        required
        maxLength={120}
      />
    </>
  );
}

export function CodeForm({
  locale,
  tenantId,
  category = false,
}: FormContext & { category?: boolean }) {
  return (
    <BillingForm
      locale={locale}
      tenantId={tenantId}
      operation={category ? "category" : "create"}
    >
      <FormField
        name="code"
        label={billingText(locale, "code")}
        required
        maxLength={40}
      />
      {category && <Labels locale={locale} />}
    </BillingForm>
  );
}

export function RuleForm({
  locale,
  tenantId,
  feeId,
  refs,
}: FormContext & { feeId: string; refs: FeeReferences }) {
  const [scope, setScope] = useState<FeeScope>("year");
  const t = (key: Parameters<typeof billingText>[1]) =>
    billingText(locale, key);
  return (
    <BillingForm locale={locale} tenantId={tenantId} operation="rule">
      <input type="hidden" name="fee_id" value={feeId} />
      <Labels locale={locale} />
      <Select
        locale={locale}
        name="year_id"
        label={t("year")}
        options={refs.year}
      />
      <Select
        locale={locale}
        name="scope"
        label={t("scope")}
        value={scope}
        onChange={(value) => setScope(value as FeeScope)}
        options={feeScopes.map((id) => ({ id, label: t(id) }))}
      />
      {scope === "year" ? (
        <input type="hidden" name="target" value="" />
      ) : (
        <Select
          key={scope}
          locale={locale}
          name="target"
          label={t("target")}
          options={refs[scope]}
        />
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField name="starts_on" type="date" label={t("starts")} required />
        <FormField name="ends_on" type="date" label={t("ends")} required />
        <FormField name="amount" label={t("amount")} required maxLength={24} />
        <Select
          locale={locale}
          name="currency"
          label={t("currency")}
          options={["XOF", "USD", "EUR"].map((id) => ({ id, label: id }))}
        />
        <Select
          locale={locale}
          name="cadence"
          label={t("cadence")}
          options={[
            { id: "once", label: t("once") },
            { id: "term", label: t("term") },
          ]}
        />
        <Select
          locale={locale}
          name="mandatory"
          label={t("requirement")}
          options={[
            { id: "true", label: t("mandatory") },
            { id: "false", label: t("optional") },
          ]}
        />
      </div>
    </BillingForm>
  );
}

export function CategoryAssignmentForm({
  locale,
  tenantId,
  refs,
  assignments,
}: FormContext & {
  refs: FeeReferences;
  assignments: Assignment[];
}) {
  const [enrollment, setEnrollment] = useState("");
  const assignment = assignments.find(
    (row) => row.enrollment_id === enrollment,
  );
  return (
    <BillingForm locale={locale} tenantId={tenantId} operation="assign">
      <Select
        locale={locale}
        name="enrollment_id"
        label={billingText(locale, "enrollment")}
        options={refs.enrollment}
        value={enrollment}
        onChange={setEnrollment}
      />
      {assignment && (
        <>
          <input type="hidden" name="id" value={assignment.id} />
          <input type="hidden" name="revision" value={assignment.revision} />
        </>
      )}
      <Select
        key={enrollment + (assignment?.category_id ?? "")}
        locale={locale}
        name="category_id"
        label={billingText(locale, "category")}
        options={
          assignment?.category_id
            ? [
                ...refs.category,
                { id: "none", label: billingText(locale, "clearCategory") },
              ]
            : refs.category
        }
      />
    </BillingForm>
  );
}
