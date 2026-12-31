import { useEffect, useMemo, useState } from "react";
import { getDocs, query, where, limit } from "firebase/firestore";

import {
  computeForecast,
  EnvelopeForecast,
  ForecastEnvelope,
  ForecastTransaction,
  GlobalForecast,
} from "@/lib/forecasting";
import { transactionsCollectionRef } from "@/lib/budgetService";
import { reportSyncIssue } from "@/lib/syncHealth";
import { DEFAULT_BUDGET_ID, type BudgetId } from "@/types/budget";
import {
  addBudgetPeriods,
  budgetMonthKeyForDate,
  budgetPeriod,
  CustomMonthConfig,
  DEFAULT_CUSTOM_MONTH_CONFIG,
} from "@/lib/budgetMonth";

interface UseSpendingForecastParams {
  userId: string | null;
  envelopes: ForecastEnvelope[];
  currentMonthTransactions: ForecastTransaction[];
  monthlyBudget: number;
  isCurrentMonth: boolean;
  pastMonthCount?: number;
  /** Config du mois budgétaire personnalisé (défaut : mois calendaires). */
  customMonthConfig?: CustomMonthConfig;
  /** Budget concerné ('default' = collections legacy). */
  budgetId?: BudgetId;
}

interface UseSpendingForecastReturn {
  globalForecast: GlobalForecast | null;
  envelopeForecasts: Record<string, EnvelopeForecast>;
  loading: boolean;
}

const formatDate = (d: Date): string => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

export function useSpendingForecast(
  params: UseSpendingForecastParams
): UseSpendingForecastReturn {
  const {
    userId,
    envelopes,
    currentMonthTransactions,
    monthlyBudget,
    isCurrentMonth,
    pastMonthCount = 3,
    customMonthConfig = DEFAULT_CUSTOM_MONTH_CONFIG,
    budgetId = DEFAULT_BUDGET_ID,
  } = params;

  const [globalForecast, setGlobalForecast] = useState<GlobalForecast | null>(
    null
  );
  const [envelopeForecasts, setEnvelopeForecasts] = useState<
    Record<string, EnvelopeForecast>
  >({});
  const [loading, setLoading] = useState(false);

  const envelopeSignature = useMemo(
    () =>
      envelopes
        .map((envelope) => `${envelope.id}:${envelope.budget}:${envelope.name}`)
        .join("|"),
    [envelopes]
  );

  const currentMonthTransactionSignature = useMemo(
    () =>
      currentMonthTransactions
        .map(
          (transaction) =>
            `${transaction.envelopeId}:${transaction.amount}:${transaction.date}`
        )
        .join("|"),
    [currentMonthTransactions]
  );

  useEffect(() => {
    let isCancelled = false;

    if (!isCurrentMonth || !userId) {
      setGlobalForecast(null);
      setEnvelopeForecasts({});
      setLoading(false);
      return;
    }

    const loadForecast = async () => {
      setLoading(true);

      try {
        const today = new Date();
        // Fenêtre historique : les N mois budgétaires précédents, se
        // terminant la veille du début de la période courante. Identique
        // aux anciennes bornes calendaires quand l'option est désactivée.
        const currentKey = budgetMonthKeyForDate(formatDate(today), customMonthConfig);
        const rangeStart = budgetPeriod(
          addBudgetPeriods(currentKey, -pastMonthCount, customMonthConfig),
          customMonthConfig,
        ).start;
        const rangeEnd = budgetPeriod(
          addBudgetPeriods(currentKey, -1, customMonthConfig),
          customMonthConfig,
        ).end;

        const txRef = transactionsCollectionRef(userId, budgetId);
        const q = query(
          txRef,
          where("date", ">=", rangeStart),
          where("date", "<=", rangeEnd),
          limit(5000)
        );

        const snapshot = await getDocs(q);
        if (isCancelled) {
          return;
        }

        const pastTransactions: ForecastTransaction[] = [];
        snapshot.forEach((doc) => {
          const data = doc.data();
          pastTransactions.push({
            envelopeId: data.envelopeId,
            amount: data.amount || 0,
            date: data.date,
            isReimbursement:
              typeof data.isReimbursement === "boolean"
                ? data.isReimbursement
                : false,
          });
        });

        const result = computeForecast({
          envelopes,
          pastTransactions,
          currentMonthTransactions,
          monthlyBudget,
          today,
          pastMonthCount,
          customMonthConfig,
        });

        setGlobalForecast(result.globalForecast);
        setEnvelopeForecasts(result.envelopeForecasts);
      } catch (error) {
        if (isCancelled) {
          return;
        }
        void reportSyncIssue("Calcul des prévisions", error);
        setGlobalForecast(null);
        setEnvelopeForecasts({});
      } finally {
        if (!isCancelled) {
          setLoading(false);
        }
      }
    };

    void loadForecast();

    return () => {
      isCancelled = true;
    };
  }, [
    userId,
    budgetId,
    isCurrentMonth,
    pastMonthCount,
    monthlyBudget,
    envelopeSignature,
    currentMonthTransactionSignature,
    customMonthConfig,
  ]);

  if (!isCurrentMonth || !userId) {
    return { globalForecast: null, envelopeForecasts: {}, loading: false };
  }

  return { globalForecast, envelopeForecasts, loading };
}
