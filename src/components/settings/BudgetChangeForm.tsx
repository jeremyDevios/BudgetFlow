"use client";

import { useId, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";

import { useCurrencyFormatting } from "@/hooks/useCurrencyFormatting";
import { addMonthsToKey, DEFAULT_CUSTOM_MONTH_CONFIG } from "@/lib/budgetMonth";
import {
  budgetSteps,
  currentBudgetMonth,
  stepAmountForMonth,
  stepIndexForMonth,
  type BudgetAxisState,
  type BudgetStepChange,
} from "@/lib/budgetSteps";
import {
  customMonthRange,
  draftMonthBounds,
  monthLong,
  monthShort,
  monthTick,
  type BudgetChangeDraft,
  type BudgetChangePreview,
} from "@/lib/budgetStepsView";

interface BudgetChangeFormProps {
  state: BudgetAxisState;
  itemId?: string;
  draft: BudgetChangeDraft;
  amountText: string;
  amount: number | null;
  preview: BudgetChangePreview;
  onDraftChange: (draft: BudgetChangeDraft) => void;
  onAmountChange: (text: string) => void;
  onSubmit: (change: BudgetStepChange) => Promise<void>;
}

/** Formulaire « Changer le montant » / « Corriger cette période ». */
export default function BudgetChangeForm({
  state,
  itemId,
  draft,
  amountText,
  amount,
  preview,
  onDraftChange,
  onAmountChange,
  onSubmit,
}: BudgetChangeFormProps) {
  const inputId = useId();
  const [saving, setSaving] = useState(false);
  const { formatShortAmount: format, symbol } = useCurrencyFormatting();

  const config = state.config ?? DEFAULT_CUSTOM_MONTH_CONFIG;
  const steps = budgetSteps(state, itemId);
  const now = currentBudgetMonth(state);
  const currentStep = steps[Math.max(stepIndexForMonth(steps, now), 0)];
  const { previousAmount } = preview;
  const difference = amount === null ? 0 : amount - previousAmount;
  const shown = amount === null ? "…" : format(amount);
  const beginning = draft.mode === "change" && draft.when === "beginning";

  const submit = async (change: BudgetStepChange | null) => {
    if (!change || saving) return;
    setSaving(true);
    try {
      await onSubmit(change);
    } finally {
      setSaving(false);
    }
  };

  const monthStepper = (month: string, onChange: (month: string) => void) => {
    const { min, max } = draftMonthBounds(steps, draft, now);
    const range = customMonthRange(month, config);
    const arrow =
      "flex h-11 w-11 items-center justify-center rounded-xl disabled:opacity-30 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500";
    return (
      <div className="flex items-center rounded-xl bg-app-bg">
        <button
          type="button" aria-label="Mois précédent" disabled={month <= min} className={arrow}
          onClick={() => onChange(addMonthsToKey(month, -1))}
        >
          <ChevronLeft className="h-5 w-5" aria-hidden="true" />
        </button>
        <span className="flex flex-1 flex-col text-center font-semibold" aria-live="polite">
          {monthLong(month)}
          {range && <span className="text-sm font-normal text-app-text-secondary">{range}</span>}
        </span>
        <button
          type="button" aria-label="Mois suivant" disabled={month >= max} className={arrow}
          onClick={() => onChange(addMonthsToKey(month, 1))}
        >
          <ChevronRight className="h-5 w-5" aria-hidden="true" />
        </button>
      </div>
    );
  };

  const option = (
    title: string,
    selected: boolean,
    oldAmount: number,
    when: string,
    strike: boolean,
    onSelect: () => void,
    extra?: ReactNode,
  ) => (
    <div
      className={`rounded-2xl border-2 ${
        selected ? "border-amber-500 bg-amber-500/10" : "border-app-border"
      }`}
    >
      <button
        type="button" role="radio" aria-checked={selected} onClick={onSelect}
        className="flex w-full flex-col gap-2.5 rounded-2xl px-4 py-3 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
      >
        <span className="flex items-center gap-2.5 font-semibold">
          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 border-amber-500">
            {selected && <span className="h-2.5 w-2.5 rounded-full bg-amber-500" />}
          </span>
          {title}
        </span>
        <span className="flex flex-wrap items-center gap-2 text-sm tabular-nums">
          <span className={`rounded-lg bg-app-bg px-2 py-1 ${strike ? "line-through" : ""}`}>
            {format(oldAmount)}
          </span>
          <span className="text-amber-700 dark:text-amber-400">→ {when} →</span>
          <span className="rounded-lg bg-amber-500 px-2 py-1 font-semibold text-black">{shown}</span>
        </span>
      </button>
      {extra}
    </div>
  );

  const chip = (label: string, when: "thisMonth" | "otherMonth" | "beginning", month: string) => {
    const selected = draft.mode === "change" && draft.when === when;
    return (
      <button
        type="button" role="radio" aria-checked={selected}
        onClick={() => onDraftChange({ mode: "change", when, month })}
        className={`min-h-11 flex-auto whitespace-nowrap rounded-xl px-1 text-[13px] font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
          selected ? "bg-amber-500 text-black" : "bg-app-bg"
        }`}
      >
        {label}
      </button>
    );
  };

  const editedIndex =
    draft.mode === "edit" ? steps.findIndex((step) => step.startMonth === draft.startMonth) : -1;
  const removable = editedIndex > 0 ? steps[editedIndex - 1] : null;

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(preview.change);
      }}
    >
      <div className="flex flex-col gap-1.5">
        <label htmlFor={inputId} className="text-sm text-app-text-secondary">
          Nouveau montant par mois
        </label>
        <div className="flex items-center rounded-2xl bg-app-bg px-4 focus-within:ring-2 focus-within:ring-amber-500">
          <input
            id={inputId}
            inputMode="decimal"
            autoComplete="off"
            value={amountText}
            onChange={(event) => onAmountChange(event.target.value)}
            className="h-14 w-full min-w-0 bg-transparent text-2xl font-semibold outline-none"
          />
          <span className="text-xl text-app-text-secondary">{symbol}</span>
        </div>
        <span className="text-sm tabular-nums text-app-text-secondary">
          {amount === null
            ? "Saisissez un montant"
            : difference === 0
              ? `${beginning ? "Montant de départ" : "Montant actuel"} : ${format(previousAmount)}`
              : `${format(previousAmount)} → ${shown} (${difference > 0 ? "+" : "−"}${format(
                  Math.abs(difference),
                )} par mois)`}
        </span>
      </div>

      {draft.mode !== "edit" && (
        <div role="radiogroup" aria-label="Type de changement" className="flex flex-col gap-3">
          {option(
            "Le montant change",
            draft.mode === "change",
            draft.mode === "change" ? previousAmount : stepAmountForMonth(steps, now) ?? 0,
            beginning
              ? "depuis le début"
              : `dès ${monthShort(draft.mode === "change" ? draft.month : now)}`,
            beginning,
            () => {
              if (draft.mode !== "change") onDraftChange({ mode: "change", when: "thisMonth", month: now });
            },
            draft.mode === "change" && (
              <div className="flex flex-col gap-2 px-3 pb-3">
                <div role="radiogroup" aria-label="À partir de quand" className="flex gap-1.5">
                  {chip("Ce mois-ci", "thisMonth", now)}
                  {chip("Autre mois", "otherMonth", addMonthsToKey(now, 1))}
                  {chip("Depuis le début", "beginning", now)}
                </div>
                {draft.when === "otherMonth" &&
                  monthStepper(draft.month, (month) => onDraftChange({ ...draft, month }))}
              </div>
            ),
          )}
          {option(
            "Je corrige une erreur",
            draft.mode === "correct",
            currentStep?.amount ?? 0,
            currentStep?.startMonth ? `depuis ${monthShort(currentStep.startMonth)}` : "depuis le début",
            true,
            () => onDraftChange({ mode: "correct" }),
          )}
        </div>
      )}

      {draft.mode === "edit" && draft.startMonth !== null && (
        <div className="flex flex-col gap-1.5">
          <span className="text-sm text-app-text-secondary">Commence en</span>
          {monthStepper(draft.month, (month) => onDraftChange({ ...draft, month }))}
        </div>
      )}

      <div className="flex flex-col gap-2">
        <span className="text-sm text-app-text-secondary">Résultat mois par mois</span>
        <ul className="grid grid-cols-6 gap-1">
          {preview.tiles.map((tile) => (
            <li
              key={tile.month}
              title={monthLong(tile.month)}
              className={`flex min-w-0 flex-col gap-0.5 rounded-lg py-2 text-center ${
                tile.changed ? "bg-amber-500 font-bold text-black" : "bg-app-bg"
              } ${tile.current ? "ring-1 ring-app-text-secondary" : ""}`}
            >
              <span className="text-xs font-normal">{monthTick(tile.month)}</span>
              <span className="truncate text-xs tabular-nums sm:text-sm">
                {tile.amount === null ? "–" : format(tile.amount).replace(/\s?[€$£]/, "")}
              </span>
            </li>
          ))}
        </ul>
        <p className="text-sm leading-snug" aria-live="polite">{preview.explanation}</p>
      </div>

      <button
        type="submit"
        disabled={!preview.change || saving}
        className="flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-amber-500 px-4 font-semibold text-black transition-colors hover:bg-amber-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-app-text disabled:cursor-not-allowed disabled:opacity-45"
      >
        {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
        {preview.submitLabel}
      </button>

      {removable && removable.amount !== null && draft.mode === "edit" && draft.startMonth !== null && (
        <button
          type="button"
          disabled={saving}
          onClick={() => void submit({ kind: "removePeriod", startMonth: draft.startMonth as string })}
          className="min-h-11 text-sm font-semibold text-app-negative focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
        >
          Supprimer ce changement (retour à {format(removable.amount)})
        </button>
      )}
    </form>
  );
}
