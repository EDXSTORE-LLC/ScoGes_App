"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { executeInvoiceDraftAction } from "./draft-actions";
import {
  feeAmountText,
  feeCurrencies,
  parseFeeAmount,
  type FeeCurrency,
} from "./money";

type Enrollment = {
  id: string;
  year_id: string;
  students: { code: string; name: string } | null;
  academic_years: { name: string } | null;
};
type Draft = {
  id: string;
  enrollment_id: string;
  year_id: string;
  term_id: string | null;
  billing_date: string;
  currency: string;
  revision: number;
};
type Props = {
  locale: "fr" | "en";
  enrollments: Enrollment[];
  terms: { id: string; year_id: string; name: string }[];
  drafts: Draft[];
  categories: {
    enrollment_id: string;
    billing_categories: { label_fr: string; label_en: string } | null;
  }[];
  snapshots: {
    draft_id: string;
    snapshot_revision: number;
    label_fr: string;
    label_en: string;
    total_minor: number;
    fee_id: string;
    adjustment_kind: Edit["kind"] | null;
    adjustment_value: number | null;
    adjustment_reason: string | null;
  }[];
};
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
  terms,
  drafts,
  snapshots,
  categories,
}: Props) {
  const fr = locale === "fr";
  const tr = (f: string, e: string) => (fr ? f : e);
  const router = useRouter();
  const [busy, start] = useTransition();
  const [enrollment, setEnrollment] = useState("");
  const [term, setTerm] = useState("");
  const [day, setDay] = useState("");
  const [currency, setCurrency] = useState<FeeCurrency>("XOF");
  const [draftId, setDraftId] = useState("");
  const [request, setRequest] = useState("");
  const [lines, setLines] = useState<Line[] | null>(null);
  const [optional, setOptional] = useState<string[]>([]);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [message, setMessage] = useState("");
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const selected = enrollments.find(({ id }) => id === enrollment);
  const draft = drafts.find(({ id }) => id === draftId);
  const category = categories.find(
    (item) => item.enrollment_id === enrollment,
  )?.billing_categories;

  function invalidatePreview() {
    setLines(null);
    setOptional([]);
    setEdits({});
    setRequest("");
  }

  function openDraft(item: Draft) {
    setDraftId(item.id);
    setEnrollment(item.enrollment_id);
    setDay(item.billing_date);
    setTerm(item.term_id ?? "");
    if (item.currency in feeCurrencies)
      setCurrency(item.currency as FeeCurrency);
    setConfirmDiscard(false);
    invalidatePreview();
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
    invalid: tr("Vérifiez les champs.", "Check the fields."),
    unavailable: tr(
      "Service temporairement indisponible.",
      "Service temporarily unavailable.",
    ),
  };

  function run(operation: "preview" | "create" | "recalculate" | "discard") {
    if (busy) return;
    setMessage("");
    if (operation !== "discard" && (!selected || !day)) {
      setMessage(errors.invalid);
      return;
    }
    const adjustments: Record<string, Edit> = {};
    if (operation === "create" || operation === "recalculate") {
      for (const [id, edit] of Object.entries(edits)) {
        if (!edit.value && !edit.reason) continue;
        const amount = parseFeeAmount(
          edit.value,
          edit.kind === "percent" ? "USD" : currency,
        );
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
            const previous = snapshots.filter(
              (line) =>
                line.draft_id === draft.id &&
                line.snapshot_revision === draft.revision,
            );
            const prior = new Map(previous.map((line) => [line.fee_id, line]));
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
                  value: feeAmountText(
                    String(saved.adjustment_value),
                    saved.adjustment_kind === "percent" ? "USD" : currency,
                    locale,
                  ),
                  reason: saved.adjustment_reason ?? "",
                };
              }
            }
            setEdits(restored);
          }
          setLines(result.lines);
          return;
        }
        setMessage(tr("Brouillon enregistré.", "Draft updated."));
        setDraftId(operation === "discard" ? "" : result.draftId);
        setConfirmDiscard(false);
        invalidatePreview();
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
    other_currency: tr("Autre devise", "Different currency"),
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
                onClick={() => openDraft(item)}
              >
                {enrollments.find(({ id }) => id === item.enrollment_id)
                  ?.students?.code ?? tr("Élève", "Student")}{" "}
                · {item.billing_date} · {item.currency}
              </Button>
            </li>
          ))}
        </ul>
        {draft && (
          <ul className="grid gap-1">
            {snapshots
              .filter(
                (line) =>
                  line.draft_id === draft.id &&
                  line.snapshot_revision === draft.revision,
              )
              .map((line, index) => (
                <li key={index}>
                  {fr ? line.label_fr : line.label_en} ·{" "}
                  {feeAmountText(String(line.total_minor), currency, locale)}{" "}
                  {currency}
                </li>
              ))}
          </ul>
        )}
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            setDraftId("");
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
              setEnrollment(event.target.value);
              setTerm("");
              invalidatePreview();
            }}
          >
            <option value="">{tr("Choisir…", "Select…")}</option>
            {enrollments.map((item) => (
              <option key={item.id} value={item.id}>
                {item.students?.code} · {item.students?.name} ·{" "}
                {item.academic_years?.name}
              </option>
            ))}
          </select>
        </label>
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
            {terms
              .filter((item) => item.year_id === selected?.year_id)
              .map((item) => (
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
                    {line.availability === "other_currency"
                      ? availability.other_currency
                      : feeAmountText(line.amount_minor, currency, locale) +
                        " " +
                        currency}
                  </p>
                  <p>
                    {availability[line.availability]} ·{" "}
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
