"use client";

import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { executeInvoiceDraftAction } from "./draft-actions";
import { loadInvoiceDraft, loadInvoiceTerms } from "./draft-reader";
import { draftPercentageText, parseDraftPercentage } from "./draft-amount";
import type { BillingEnrollment } from "./draft-read-model";
import {
  feeAmountText,
  feeCurrencies,
  parseFeeAmount,
  type FeeCurrency,
} from "./money";

type Props = {
  locale: "fr" | "en";
  enrollments: BillingEnrollment[];
  drafts: {
    id: string;
    billing_date: string;
    currency: string;
    studentCode: string | null;
  }[];
  enrollmentPagination: ReactNode;
  draftPagination: ReactNode;
};
type DraftDetail = NonNullable<Awaited<ReturnType<typeof loadInvoiceDraft>>>;
type Result = Awaited<ReturnType<typeof executeInvoiceDraftAction>>;
type Line = Extract<Result, { lines: unknown }>["lines"][number];
type Edit = {
  kind: "fixed" | "percent" | "penalty";
  value: string;
  reason: string;
};

export function InvoiceDraftEditor({
  locale,
  enrollments,
  drafts,
  enrollmentPagination,
  draftPagination,
}: Props) {
  const fr = locale === "fr";
  const tr = (f: string, e: string) => (fr ? f : e);
  const router = useRouter();
  const [busy, start] = useTransition();
  const [enrollment, setEnrollment] = useState("");
  const [term, setTerm] = useState("");
  const [day, setDay] = useState("");
  const [currency, setCurrency] = useState<FeeCurrency>("XOF");
  const [detail, setDetail] = useState<DraftDetail | null>(null);
  const [terms, setTerms] = useState<{ id: string; name: string }[]>([]);
  const [termsReady, setTermsReady] = useState(false);
  const [request, setRequest] = useState("");
  const [lines, setLines] = useState<Line[] | null>(null);
  const [optional, setOptional] = useState<string[]>([]);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [message, setMessage] = useState("");
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const enrollmentOptions =
    detail && !enrollments.some(({ id }) => id === detail.enrollment.id)
      ? [...enrollments, detail.enrollment]
      : enrollments;
  const selected = enrollmentOptions.find(({ id }) => id === enrollment);
  const draft = detail?.draft;
  const snapshots = detail?.snapshots ?? [];
  const category = selected?.enrollment_billing_categories?.billing_categories;
  function invalidatePreview() {
    setLines(null);
    setOptional([]);
    setEdits({});
    setRequest("");
  }

  function openDraft(id: string) {
    start(async () => {
      try {
        if (!(await syncDraft(id))) setMessage(errors.unavailable);
        else setMessage("");
      } catch {
        setMessage(errors.unavailable);
      }
    });
  }

  async function syncDraft(id: string) {
    const next = await loadInvoiceDraft(id);
    if (!next || !(next.draft.currency in feeCurrencies)) return false;
    const options = await loadInvoiceTerms(next.enrollment.year_id);
    if (!options) return false;
    setDetail(next);
    setEnrollment(next.enrollment.id);
    setDay(next.draft.billing_date);
    setTerm(next.draft.term_id ?? "");
    setCurrency(next.draft.currency as FeeCurrency);
    setTerms(options);
    setTermsReady(true);
    setConfirmDiscard(false);
    invalidatePreview();
    return true;
  }
  const errors = {
    denied: tr("Accès refusé.", "Access denied."),
    stale: tr(
      "Brouillon modifié. Actualisez la page.",
      "Draft changed. Refresh the page.",
    ),
    conflict: tr(
      "Un brouillon ou une réservation existe déjà.",
      "A draft or reservation already exists.",
    ),
    quarantined: tr(
      "Un frais obligatoire présente un conflit historique de fréquence.",
      "A mandatory fee has a historical cadence conflict.",
    ),
    termRequired: tr(
      "Sélectionnez une période scolaire valide.",
      "Select a valid academic term.",
    ),
    selectionUnavailable: tr(
      "La sélection contient des frais indisponibles ou aucun frais.",
      "The selection contains unavailable fees or no fees.",
    ),
    ambiguous: tr(
      "Des règles de frais de même priorité sont incompatibles.",
      "Fee rules of equal priority conflict.",
    ),
    previewLimit: tr(
      "Trop de frais correspondent à cette facturation.",
      "Too many fees match this billing context.",
    ),
    invalid: tr("Vérifiez les champs.", "Check the fields."),
    unavailable: tr(
      "Service temporairement indisponible.",
      "Service temporarily unavailable.",
    ),
  };

  function run(operation: "preview" | "create" | "recalculate" | "discard") {
    if (busy) return;
    setMessage("");
    if (operation !== "discard" && (!selected || !day || !termsReady)) {
      setMessage(errors.invalid);
      return;
    }
    const adjustments: Record<string, Edit> = {};
    if (operation === "create" || operation === "recalculate") {
      for (const [id, edit] of Object.entries(edits)) {
        if (!edit.value && !edit.reason) continue;
        const amount =
          edit.kind === "percent"
            ? parseDraftPercentage(edit.value)
            : parseFeeAmount(edit.value, currency);
        if (amount === null || amount === 0n || !edit.reason.trim()) {
          setMessage(errors.invalid);
          return;
        }
        adjustments[id] = { ...edit, value: amount.toString() };
      }
    }
    const base = {
      enrollment,
      year: selected?.year_id,
      term: term || null,
      day,
      currency,
    };
    const key = request || crypto.randomUUID();
    if (operation === "create") setRequest(key);
    start(async () => {
      const payload =
        operation === "discard"
          ? { operation, draft: draft?.id, revision: draft?.revision }
          : operation === "preview"
            ? { ...base, operation, draft: draft?.id ?? null }
            : operation === "create"
              ? { ...base, operation, optional, adjustments, request: key }
              : {
                  ...base,
                  operation,
                  optional,
                  adjustments,
                  draft: draft?.id,
                  revision: draft?.revision,
                };
      try {
        const result = await executeInvoiceDraftAction(payload);
        if (!result.ok) {
          setMessage(errors[result.error]);
          return;
        }
        if (result.lines) {
          if (draft && !lines) {
            const prior = new Map(snapshots.map((line) => [line.fee_id, line]));
            const available = result.lines.filter(
              (line) =>
                line.availability === "available" && prior.has(line.fee_id),
            );
            setOptional(
              available
                .filter((line) => !line.mandatory)
                .map((line) => line.fee_id),
            );
            const restored: Record<string, Edit> = {};
            for (const line of available) {
              const saved = prior.get(line.fee_id);
              if (saved?.adjustment_kind && saved.adjustment_value !== null) {
                restored[line.fee_id] = {
                  kind: saved.adjustment_kind,
                  value:
                    saved.adjustment_kind === "percent"
                      ? draftPercentageText(saved.adjustment_value, locale)
                      : feeAmountText(saved.adjustment_value, currency, locale),
                  reason: saved.adjustment_reason ?? "",
                };
              }
            }
            setEdits(restored);
          }
          setLines(result.lines);
          return;
        }
        setDetail(null);
        if (operation === "discard") {
          setConfirmDiscard(false);
          invalidatePreview();
        } else if (!(await syncDraft(result.draftId).catch(() => false))) {
          setEnrollment("");
          setTerms([]);
          setTermsReady(false);
          invalidatePreview();
          setMessage(
            tr(
              "Brouillon enregistré. Rouvrez-le pour continuer.",
              "Draft saved. Reopen it to continue.",
            ),
          );
          router.refresh();
          return;
        }
        setMessage(tr("Brouillon enregistré.", "Draft updated."));
        router.refresh();
      } catch {
        setMessage(errors.unavailable);
      }
    });
  }

  const availability = {
    available: tr("Disponible", "Available"),
    reserved: tr(
      "Déjà réservé dans un autre brouillon",
      "Reserved in another draft",
    ),
    quarantined: tr(
      "Conflit historique de fréquence",
      "Historical cadence conflict",
    ),
    term_required: tr(
      "Une période est requise",
      "An academic term is required",
    ),
  };

  return (
    <div className="grid min-w-0 gap-4">
      <section className="grid gap-2">
        <h2 className="font-semibold">
          {tr("Brouillons actifs", "Active drafts")}
        </h2>
        {drafts.length === 0 && <p>{tr("Aucun brouillon.", "No drafts.")}</p>}
        <ul className="grid gap-2">
          {drafts.map((item) => (
            <li key={item.id}>
              <Button
                type="button"
                variant="secondary"
                onClick={() => openDraft(item.id)}
                disabled={busy}
              >
                {item.studentCode ?? tr("Élève", "Student")} ·{" "}
                {item.billing_date} · {item.currency}
              </Button>
            </li>
          ))}
        </ul>
        {draftPagination}
        {detail && (
          <p>
            {tr("Total enregistré", "Saved total")} ·{" "}
            {feeAmountText(detail.totalMinor, currency, locale)} {currency}
          </p>
        )}
        {draft && (
          <ul className="grid gap-1">
            {snapshots.map((line) => (
              <li key={line.fee_id}>
                {fr ? line.label_fr : line.label_en} ·{" "}
                {feeAmountText(line.total_minor, currency, locale)} {currency}
              </li>
            ))}
          </ul>
        )}
        <Button
          type="button"
          variant="secondary"
          disabled={busy}
          onClick={() => {
            setDetail(null);
            if (!enrollments.some(({ id }) => id === enrollment)) {
              setEnrollment("");
              setTerms([]);
              setTermsReady(false);
            }
            setConfirmDiscard(false);
            invalidatePreview();
          }}
        >
          {tr("Nouveau brouillon", "New draft")}
        </Button>
      </section>
      <fieldset disabled={busy} className="grid min-w-0 gap-3">
        <legend className="font-semibold">
          {tr("Profil de facturation", "Billing profile")}
        </legend>
        <label className="grid gap-1">
          {tr("Inscription et année", "Enrollment and academic year")}
          <select
            className="min-w-0 rounded border p-2"
            disabled={Boolean(draft)}
            value={enrollment}
            onChange={(event) => {
              const item = enrollmentOptions.find(
                ({ id }) => id === event.target.value,
              );
              setEnrollment(item?.id ?? "");
              setTerms([]);
              setTermsReady(false);
              setTerm("");
              invalidatePreview();
              if (item)
                start(async () => {
                  try {
                    const options = await loadInvoiceTerms(item.year_id);
                    if (!options) {
                      setMessage(errors.unavailable);
                      return;
                    }
                    setTerms(options);
                    setTermsReady(true);
                    setMessage("");
                  } catch {
                    setMessage(errors.unavailable);
                  }
                });
            }}
          >
            <option value="">{tr("Choisir…", "Select…")}</option>
            {enrollmentOptions.map((item) => (
              <option key={item.id} value={item.id}>
                {item.students?.code} · {item.students?.name} ·{" "}
                {item.academic_years?.name}
              </option>
            ))}
          </select>
        </label>
        {enrollmentPagination}
        <label className="grid gap-1">
          {tr("Période de facturation", "Billing period")}
          <select
            className="min-w-0 rounded border p-2"
            value={term}
            onChange={(event) => {
              setTerm(event.target.value);
              invalidatePreview();
            }}
          >
            <option value="">
              {tr("Année entière", "Full academic year")}
            </option>
            {terms.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1">
          {tr("Date de facturation", "Billing date")}
          <input
            className="min-w-0 rounded border p-2"
            type="date"
            value={day}
            onChange={(event) => {
              setDay(event.target.value);
              invalidatePreview();
            }}
          />
        </label>
        <label className="grid gap-1">
          {tr("Devise", "Currency")}
          <select
            className="min-w-0 rounded border p-2"
            disabled={Boolean(draft)}
            value={currency}
            onChange={(event) => {
              setCurrency(event.target.value as FeeCurrency);
              invalidatePreview();
            }}
          >
            {Object.keys(feeCurrencies).map((code) => (
              <option key={code}>{code}</option>
            ))}
          </select>
        </label>
        {selected && (
          <p>
            {tr("Catégorie de facturation", "Billing category")} ·{" "}
            {category
              ? fr
                ? category.label_fr
                : category.label_en
              : tr("Aucune", "None")}
          </p>
        )}
        <Button type="button" onClick={() => run("preview")}>
          {tr("Prévisualiser les frais", "Preview fees")}
        </Button>
        {lines && (
          <section
            className="grid gap-3"
            aria-label={tr("Aperçu des frais", "Fee preview")}
          >
            {lines.length === 0 && (
              <p>{tr("Aucun frais applicable.", "No applicable fees.")}</p>
            )}
            {lines.map((line) => {
              const title = fr ? line.label_fr : line.label_en;
              const included = line.mandatory || optional.includes(line.fee_id);
              const edit = edits[line.fee_id] ?? {
                kind: "fixed",
                value: "",
                reason: "",
              };
              const changeEdit = (patch: Partial<Edit>) =>
                setEdits({ ...edits, [line.fee_id]: { ...edit, ...patch } });
              return (
                <section
                  className="grid min-w-0 gap-2 rounded border p-3"
                  key={line.fee_id}
                >
                  <h3 className="font-semibold break-words">{title}</h3>
                  <p>
                    {feeAmountText(line.amount_minor, line.currency, locale)}{" "}
                    {line.currency}
                  </p>
                  <p>
                    {line.availability === "other_currency"
                      ? tr("Brouillon requis en ", "Draft required in ") +
                        line.currency
                      : availability[line.availability]}{" "}
                    ·{" "}
                    {line.mandatory
                      ? tr("Obligatoire", "Mandatory")
                      : tr("Facultatif", "Optional")}
                  </p>
                  {!line.mandatory && line.availability === "available" && (
                    <label>
                      <input
                        type="checkbox"
                        checked={included}
                        onChange={(event) => {
                          setOptional(
                            event.target.checked
                              ? [...optional, line.fee_id]
                              : optional.filter((id) => id !== line.fee_id),
                          );
                          if (!event.target.checked)
                            setEdits(
                              Object.fromEntries(
                                Object.entries(edits).filter(
                                  ([id]) => id !== line.fee_id,
                                ),
                              ),
                            );
                        }}
                      />{" "}
                      {tr("Inclure", "Include")} {title}
                    </label>
                  )}
                  {included && line.availability === "available" && (
                    <>
                      <label className="grid gap-1">
                        {tr("Ajustement", "Adjustment")}
                        <select
                          value={edit.kind}
                          onChange={(event) =>
                            changeEdit({
                              kind: event.target.value as Edit["kind"],
                            })
                          }
                        >
                          <option value="fixed">
                            {tr("Remise fixe", "Fixed reduction")}
                          </option>
                          <option value="percent">
                            {tr(
                              "Remise en pourcentage",
                              "Percentage reduction",
                            )}
                          </option>
                          <option value="penalty">
                            {tr("Pénalité manuelle", "Manual penalty")}
                          </option>
                        </select>
                      </label>
                      <label className="grid gap-1">
                        {tr("Valeur", "Value")}
                        <input
                          maxLength={20}
                          inputMode="decimal"
                          value={edit.value}
                          onChange={(event) =>
                            changeEdit({ value: event.target.value })
                          }
                        />
                      </label>
                      <label className="grid gap-1">
                        {tr("Motif", "Reason")}
                        <input
                          maxLength={500}
                          value={edit.reason}
                          onChange={(event) =>
                            changeEdit({ reason: event.target.value })
                          }
                        />
                      </label>
                    </>
                  )}
                </section>
              );
            })}
            <Button
              type="button"
              disabled={
                lines.length === 0 ||
                lines.some(
                  (line) =>
                    line.mandatory && line.availability === "quarantined",
                )
              }
              onClick={() => run(draft ? "recalculate" : "create")}
            >
              {draft
                ? tr("Recalculer explicitement", "Recalculate draft")
                : tr("Créer le brouillon", "Create draft")}
            </Button>
          </section>
        )}
        {draft && (
          <label>
            <input
              type="checkbox"
              checked={confirmDiscard}
              onChange={(event) => setConfirmDiscard(event.target.checked)}
            />{" "}
            {tr("Confirmer l’abandon du brouillon", "Confirm discard of draft")}
          </label>
        )}
        {draft && (
          <Button
            type="button"
            variant="secondary"
            disabled={!confirmDiscard}
            onClick={() => run("discard")}
          >
            {tr("Abandonner le brouillon", "Discard draft")}
          </Button>
        )}
      </fieldset>
      <p role="status" aria-live="polite">
        {busy ? tr("Traitement…", "Working…") : message}
      </p>
    </div>
  );
}
