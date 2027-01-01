"use client";

import { useCallback, useMemo } from "react";
import { ChevronRight } from "lucide-react";

import { BudgetSparkline } from "@/components/settings/BudgetStepChart";
import { useCurrencyFormatting } from "@/hooks/useCurrencyFormatting";
import {
  budgetSteps,
  currentBudgetMonth,
  stepAmountForMonth,
  stepIndexForMonth,
  type BudgetAxisState,
} from "@/lib/budgetSteps";
import { monthShort, nextChangeMonth } from "@/lib/budgetStepsView";

interface BudgetAmountRowProps {
  label: string;
  state: BudgetAxisState;
  onOpen: () => void;
}

/** Un montant du budget global : valeur, dernier changement et tendance. */
export default function BudgetAmountRow({ label, state, onOpen }: BudgetAmountRowProps) {
  const { formatShortAmount: format } = useCurrencyFormatting();
  const now = currentBudgetMonth(state);
  const steps = useMemo(() => budgetSteps(state), [state]);
  const amountFor = useCallback((month: string) => stepAmountForMonth(steps, month) ?? 0, [steps]);
  const current = steps[stepIndexForMonth(steps, now)];
  const planned = nextChangeMonth(steps, now);

  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full min-w-0 items-center gap-3 rounded-2xl border border-app-border bg-app-bg p-4 text-left transition-colors hover:border-amber-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
    >
      <span className="min-w-0 flex-1">
        <span className="block text-sm text-app-text-secondary">{label}</span>
        <span className="block text-2xl font-semibold tabular-nums">{format(amountFor(now))}</span>
        <span className="block text-sm text-app-text-secondary">
          {current?.startMonth ? `Modifié en ${monthShort(current.startMonth)}` : "Depuis le début"}
        </span>
        {planned && (
          <span className="block text-sm font-semibold text-amber-700 dark:text-amber-400">
            Change en {monthShort(planned)}
          </span>
        )}
      </span>
      <BudgetSparkline amountFor={amountFor} currentMonth={now} />
      <ChevronRight className="h-5 w-5 shrink-0 text-app-text-secondary" aria-hidden="true" />
    </button>
  );
}
