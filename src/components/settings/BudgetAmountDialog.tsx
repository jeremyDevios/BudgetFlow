"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Pencil, X } from "lucide-react";

import BudgetChangeForm from "@/components/settings/BudgetChangeForm";
import BudgetStepChart from "@/components/settings/BudgetStepChart";
import { useCurrencyFormatting } from "@/hooks/useCurrencyFormatting";
import {
  activeItems,
  budgetSteps,
  currentBudgetMonth,
  stepAmountForMonth,
  type BudgetAxisState,
  type BudgetStepChange,
} from "@/lib/budgetSteps";
import {
  historyRows,
  monthShort,
  parseAmountInput,
  previewBudgetChange,
  recentChanges,
  sinceLabel,
  type BudgetChangeDraft,
} from "@/lib/budgetStepsView";

interface BudgetAmountDialogProps {
  /** « Salaire », « Charges fixes » ou « Épargne ». */
  title: string;
  /** Budget concerné : chaque budget a ses propres historiques. */
  budgetName: string;
  state: BudgetAxisState;
  /** Poste ouvert d'emblée ; absent, la vue d'ensemble. */
  initialItemId?: string;
  onSave: (change: BudgetStepChange, itemId?: string) => Promise<void>;
  onClose: () => void;
  /** Message d'annulation : dans la fenêtre, il reste accessible au clavier. */
  children?: ReactNode;
}

const inputText = (amount: number) => String(amount).replace(".", ",");

/** Fiche d'un montant : courbe en paliers, historique et formulaire. */
export default function BudgetAmountDialog({
  title,
  budgetName,
  state,
  initialItemId,
  onSave,
  onClose,
  children,
}: BudgetAmountDialogProps) {
  const { formatShortAmount: format } = useCurrencyFormatting();
  const items = useMemo(() => activeItems(state), [state]);
  const [selectedId, setSelectedId] = useState<string | undefined>(initialItemId);
  const item = items.find((entry) => entry.id === selectedId);
  const itemId = item?.id;
  /** Un total de postes se lit mais ne se modifie pas : chaque poste a sa fiche. */
  const overview = items.length > 0 && !item;

  const now = currentBudgetMonth(state);
  const steps = useMemo(() => budgetSteps(state, itemId), [state, itemId]);
  const currentAmount = stepAmountForMonth(steps, now) ?? 0;

  const [draft, setDraft] = useState<BudgetChangeDraft>({ mode: "change", when: "thisMonth", month: now });
  const [amountText, setAmountText] = useState(inputText(currentAmount));
  const amount = parseAmountInput(amountText);

  const startChange = useCallback(() => {
    setDraft({ mode: "change", when: "thisMonth", month: now });
    setAmountText(inputText(currentAmount));
  }, [now, currentAmount]);

  // Après un enregistrement, une annulation ou un changement de poste, le
  // formulaire repart du montant réellement en vigueur.
  useEffect(() => startChange(), [startChange, steps]);

  const preview = useMemo(
    () => previewBudgetChange(state, draft, amount, format, itemId),
    [state, draft, amount, format, itemId],
  );
  const chartSteps = overview ? steps : preview.steps;
  const amountFor = useCallback(
    (month: string) => stepAmountForMonth(chartSteps, month) ?? 0,
    [chartSteps],
  );

  const editPeriod = (startMonth: string | null, periodAmount: number) => {
    setDraft({ mode: "edit", startMonth, month: startMonth ?? now });
    setAmountText(inputText(periodAmount));
  };

  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    const { overflow } = document.body.style;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = overflow;
      opener?.focus?.();
    };
  }, []);

  const keepFocusInside = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab" || !panelRef.current) return;
    const focusable = [
      ...panelRef.current.querySelectorAll<HTMLElement>(
        "button:not([disabled]):not([tabindex='-1']), input:not([disabled])",
      ),
    ];
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === panelRef.current)) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  };

  const rows = historyRows(steps, now);
  const changes = overview ? recentChanges(state, items).slice(0, 8) : [];
  const card = "rounded-2xl border border-app-border bg-app-surface p-4 sm:p-5";

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center sm:p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={`${title}, budget ${budgetName}`}
        tabIndex={-1}
        onKeyDown={keepFocusInside}
        className="max-h-[94vh] w-full max-w-5xl overflow-y-auto rounded-t-3xl border border-app-border bg-app-bg p-4 text-app-text shadow-2xl outline-none sm:rounded-3xl sm:p-6"
      >
        <header className="mb-4 flex items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-bold">{title}</h2>
              <span className="rounded-full bg-app-surface px-3 py-1 text-sm text-app-text-secondary">
                {budgetName}
              </span>
            </div>
          </div>
          <button
            type="button" onClick={onClose} aria-label="Fermer"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-app-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </header>

        {items.length > 0 && (
          <div role="group" aria-label="Postes" className="mb-4 flex flex-wrap gap-2">
            {[undefined, ...items].map((entry) => {
              const selected = entry?.id === itemId;
              return (
                <button
                  key={entry?.id ?? "total"} type="button" aria-pressed={selected}
                  onClick={() => setSelectedId(entry?.id)}
                  className={`min-h-11 rounded-full border-2 px-4 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                    selected ? "border-amber-500 bg-amber-500/10" : "border-app-border bg-app-surface"
                  }`}
                >
                  <span className="font-semibold">{entry ? entry.name || "Sans nom" : "Total"}</span>
                  {entry && (
                    <span className="ml-2 tabular-nums">
                      {format(stepAmountForMonth(budgetSteps(state, entry.id), now) ?? 0)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        <div className={`grid items-start gap-4 ${overview ? "" : "lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:grid-rows-[auto_1fr]"}`}>
          <section className={card} aria-label="Évolution">
            <p className="text-sm text-app-text-secondary">{item ? item.name || "Sans nom" : title}</p>
            <p className="text-4xl font-bold tabular-nums">{format(currentAmount)}</p>
            <p className="mb-3 text-sm text-app-text-secondary">
              {preview.change && !overview && amount !== null
                ? `Aperçu avec ${format(amount)}`
                : sinceLabel(steps, now)}
            </p>
            <BudgetStepChart
              amountFor={amountFor}
              currentMonth={now}
              format={format}
              steps={overview ? undefined : steps}
              onSelect={overview ? undefined : (step) => editPeriod(step.startMonth, step.amount ?? 0)}
            />
          </section>

          {!overview && (
            <section className={`${card} lg:row-span-2`} aria-label="Changement">
              <div className="mb-4 flex min-h-11 items-center justify-between gap-3">
                <h3 className="text-lg font-bold">
                  {draft.mode === "edit" ? "Corriger cette période" : "Changer le montant"}
                </h3>
                {draft.mode === "edit" && (
                  <button
                    type="button" onClick={startChange}
                    className="min-h-11 rounded-full bg-app-bg px-4 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                  >
                    Annuler
                  </button>
                )}
              </div>
              <BudgetChangeForm
                state={state}
                itemId={itemId}
                draft={draft}
                amountText={amountText}
                amount={amount}
                preview={preview}
                onDraftChange={(next) => {
                  // Le montant de départ n'est pas celui d'aujourd'hui : tant que
                  // rien n'est saisi, proposer celui que le choix va remplacer.
                  const untouched = amount === preview.previousAmount;
                  setDraft(next);
                  if (untouched) {
                    setAmountText(
                      inputText(previewBudgetChange(state, next, amount, format, itemId).previousAmount),
                    );
                  }
                }}
                onAmountChange={setAmountText}
                onSubmit={(change) => onSave(change, itemId)}
              />
            </section>
          )}

          {overview ? (
            <section className={card}>
              <h3 className="mb-2 text-lg font-bold">Derniers changements</h3>
              {changes.length === 0 ? (
                <p className="text-sm text-app-text-secondary">
                  Aucun changement pour l’instant. Choisissez un poste pour modifier son montant.
                </p>
              ) : (
                <ul>
                  {changes.map((change) => (
                    <li key={`${change.itemId}-${change.month}`}>
                      <button
                        type="button" onClick={() => setSelectedId(change.itemId)}
                        className="flex min-h-12 w-full items-center gap-3 rounded-xl px-2 text-left text-sm hover:bg-app-bg focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                      >
                        <span className="w-20 shrink-0 text-app-text-secondary">{monthShort(change.month)}</span>
                        <span className="min-w-0 flex-1 truncate font-semibold">{change.name || "Sans nom"}</span>
                        <span className="tabular-nums">
                          {change.from === null
                            ? `Ajouté à ${format(change.to)}`
                            : `${format(change.from)} → ${format(change.to)}`}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : (
            <section className={card}>
              <h3 className="mb-2 text-lg font-bold">Historique</h3>
              <ul>
                {rows.map((row) => {
                  const selected = draft.mode === "edit" && draft.startMonth === row.startMonth;
                  return (
                    <li key={row.startMonth ?? "debut"}>
                      <button
                        type="button"
                        aria-label={`Corriger la période ${row.period}, ${format(row.amount)}`}
                        onClick={() => editPeriod(row.startMonth, row.amount)}
                        className={`flex min-h-14 w-full items-center gap-3 rounded-xl px-2 py-1.5 text-left hover:bg-app-bg focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                          selected ? "bg-amber-500/10" : ""
                        }`}
                      >
                        <span
                          className={`h-3 w-3 shrink-0 rounded-full border-2 border-amber-500 ${
                            row.status === "current" ? "bg-amber-500" : ""
                          }`}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block font-semibold tabular-nums">{format(row.amount)}</span>
                          <span className="block text-sm text-app-text-secondary">{row.period}</span>
                        </span>
                        <span className="text-right text-sm tabular-nums">
                          <span className="block">
                            {row.delta === null
                              ? "Départ"
                              : `${row.delta > 0 ? "+" : "−"}${format(Math.abs(row.delta))}`}
                          </span>
                          {row.status && (
                            <span className="block font-semibold text-amber-700 dark:text-amber-400">
                              {row.status === "current" ? "En cours" : "Prévu"}
                            </span>
                          )}
                        </span>
                        <Pencil className="h-4 w-4 shrink-0 text-app-text-secondary" aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </div>
        {children}
      </div>
    </div>
  );
}
