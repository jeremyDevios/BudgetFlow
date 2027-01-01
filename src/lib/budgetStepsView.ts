/**
 * Mise en forme des paliers d'un montant : libellés français, géométrie de la
 * courbe et texte du formulaire de changement. Aucune écriture, aucun accès
 * réseau : tout ce qui est affiché se teste sans interface.
 */

import { addMonthsToKey, effectiveStartDay, type CustomMonthConfig } from "@/lib/budgetMonth";
import {
  applyBudgetStepChange,
  budgetSteps,
  currentBudgetMonth,
  periodStartBounds,
  stepAmountForMonth,
  stepEndMonth,
  stepIndexForMonth,
  type BudgetAxisState,
  type BudgetStep,
  type BudgetStepChange,
} from "@/lib/budgetSteps";

const SHORT = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];
const LONG = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];

/** Mois passés (mois en cours compris) et mois futurs montrés par la courbe. */
export const CHART_PAST_MONTHS = 12;
export const CHART_FUTURE_MONTHS = 3;

const monthIndex = (key: string) => Number(key.slice(5, 7)) - 1;

/** `"2026-09"` → `"sept. 2026"`. */
export const monthShort = (key: string) => `${SHORT[monthIndex(key)]} ${key.slice(0, 4)}`;
/** `"2026-09"` → `"sept."`. */
export const monthTick = (key: string) => SHORT[monthIndex(key)];
/** `"2026-09"` → `"septembre 2026"`. */
export const monthLong = (key: string) => `${LONG[monthIndex(key)]} ${key.slice(0, 4)}`;
/** `"2026-04"` → `"d’avril 2026"`, `"2026-09"` → `"de septembre 2026"`. */
export const ofMonth = (key: string) =>
  (/^[ao]/.test(LONG[monthIndex(key)]) ? "d’" : "de ") + monthLong(key);

/** Dates d'un mois budgétaire décalé : `"du 25 janv. au 24 févr."`, sinon `null`. */
export function customMonthRange(key: string, config: CustomMonthConfig): string | null {
  const next = addMonthsToKey(key, 1);
  const start = effectiveStartDay(key, config);
  const nextStart = effectiveStartDay(next, config);
  if (start === 1 && nextStart === 1) return null;
  if (nextStart === 1) return `du ${start} à fin ${monthTick(key)}`;
  return `du ${start} ${monthTick(key)} au ${nextStart - 1} ${monthTick(next)}`;
}

/** « Depuis sept. 2026 » ou « Depuis le début », pour le palier en cours. */
export function sinceLabel(steps: BudgetStep[], month: string): string {
  const step = steps[stepIndexForMonth(steps, month)];
  if (!step) return steps[0]?.startMonth ? `Dès ${monthShort(steps[0].startMonth)}` : "";
  return step.startMonth === null ? "Depuis le début" : `Depuis ${monthShort(step.startMonth)}`;
}

/** Prochain changement programmé, s'il y en a un. */
export function nextChangeMonth(steps: BudgetStep[], month: string): string | null {
  return steps.find((step) => step.startMonth !== null && step.startMonth > month)?.startMonth ?? null;
}

export interface BudgetHistoryRow {
  startMonth: string | null;
  amount: number;
  /** Écart avec la période précédente, `null` pour le départ. */
  delta: number | null;
  period: string;
  status: "current" | "planned" | null;
}

/** Lignes de l'historique, de la plus récente à la plus ancienne. */
export function historyRows(steps: BudgetStep[], month: string): BudgetHistoryRow[] {
  const current = stepIndexForMonth(steps, month);
  return steps
    .map((step, index): BudgetHistoryRow => {
      const end = stepEndMonth(steps, index);
      const { startMonth } = step;
      const planned = startMonth !== null && startMonth > month;
      let period: string;
      if (startMonth === null) period = end ? `Jusqu’à ${monthShort(end)}` : "Depuis le début";
      else if (planned) period = `À partir de ${monthShort(startMonth)}`;
      else if (end === startMonth) period = monthShort(startMonth);
      else period = `${monthShort(startMonth)} → ${end ? monthShort(end) : "aujourd’hui"}`;
      return {
        startMonth,
        amount: step.amount ?? 0,
        delta: index === 0 ? null : (step.amount ?? 0) - (steps[index - 1].amount ?? 0),
        period,
        status: index === current ? "current" : planned ? "planned" : null,
      };
    })
    .reverse();
}

// ---------------------------------------------------------------------------
// Courbe en paliers
// ---------------------------------------------------------------------------

export interface StepChartGeometry {
  /** Tracé des mois passés, mois en cours compris. */
  past: string;
  /** Tracé des mois à venir. */
  future: string;
  /** Position de la limite « À venir ». */
  futureX: number;
  dots: { x: number; y: number }[];
  labels: { x: number; y: number; amount: number }[];
  ticks: { x: number; label: string }[];
  months: string[];
}

/** Géométrie de la courbe : un montant change d'un coup, jamais en pente. */
export function stepChartGeometry(
  amountFor: (month: string) => number,
  currentMonth: string,
  width: number,
  height: number,
): StepChartGeometry {
  const count = CHART_PAST_MONTHS + CHART_FUTURE_MONTHS;
  const first = addMonthsToKey(currentMonth, 1 - CHART_PAST_MONTHS);
  const months = Array.from({ length: count }, (_, i) => addMonthsToKey(first, i));
  const values = months.map(amountFor);
  const column = width / count;
  const top = 30;
  const bottom = height - 34;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const spread = max - min || max * 0.1 || 1;
  const yOf = (value: number) =>
    bottom - ((value - min + spread * 0.25) / (max - min + spread * 0.5)) * (bottom - top);
  const round = (value: number) => Number(value.toFixed(1));

  const line = (from: number, to: number) => {
    let path = "";
    for (let i = from; i < to; i += 1) {
      path += `V${round(yOf(values[i]))}H${round((i + 1) * column)}`;
    }
    return path;
  };

  const dots: StepChartGeometry["dots"] = [];
  const labels: StepChartGeometry["labels"] = [];
  let lastLabel = { index: -9, y: 0 };
  values.forEach((value, i) => {
    if (i > 0 && value === values[i - 1]) return;
    const y = yOf(value);
    if (i > 0) dots.push({ x: round(i * column), y: round(y) });
    // Sous la ligne, sauf si le palier suivant descend et couperait le texte.
    const following = values.slice(i).find((other) => other !== value);
    const labelY = y + (following !== undefined && following < value ? -9 : 19);
    if (i - lastLabel.index >= 3 || Math.abs(labelY - lastLabel.y) >= 17) {
      labels.push({ x: round(i * column + (i > 0 ? 7 : 0)), y: round(labelY), amount: value });
      lastLabel = { index: i, y: labelY };
    }
  });

  const futureX = round(CHART_PAST_MONTHS * column);
  const startY = round(yOf(values[0]));
  return {
    past: `M0 ${startY}${line(0, CHART_PAST_MONTHS)}`,
    future: `M${futureX} ${round(yOf(values[CHART_PAST_MONTHS - 1]))}${line(CHART_PAST_MONTHS, count)}`,
    futureX,
    dots,
    labels,
    ticks: months
      .map((month, i) => ({ x: round((i + 0.5) * column), label: monthTick(month), i }))
      .filter(({ i }) => i % 3 === 2)
      .map(({ x, label }) => ({ x, label })),
    months,
  };
}

/** Mini-courbe des 12 derniers mois, dans un cadre de 72 × 28. */
export function sparklinePath(amountFor: (month: string) => number, currentMonth: string): string {
  const values = Array.from({ length: CHART_PAST_MONTHS }, (_, i) =>
    amountFor(addMonthsToKey(currentMonth, i + 1 - CHART_PAST_MONTHS)),
  );
  const min = Math.min(...values);
  const max = Math.max(...values);
  const yOf = (value: number) => (max === min ? 14 : 24 - ((value - min) / (max - min)) * 20);
  return values
    .map((value, i) => `${i === 0 ? "M0 " : "V"}${yOf(value).toFixed(1)}H${(i + 1) * 6}`)
    .join("");
}

// ---------------------------------------------------------------------------
// Formulaire de changement
// ---------------------------------------------------------------------------

/** Choix faits dans le formulaire, avant enregistrement. */
export type BudgetChangeDraft =
  | { mode: "change"; when: "thisMonth" | "otherMonth" | "beginning"; month: string }
  | { mode: "correct" }
  | { mode: "edit"; startMonth: string | null; month: string };

export interface BudgetChangePreview {
  /** À enregistrer, ou `null` si la saisie est vide ou ne change rien. */
  change: BudgetStepChange | null;
  /** Paliers obtenus. */
  steps: BudgetStep[];
  /** Montant remplacé. */
  previousAmount: number;
  /** Six mois autour du changement. */
  tiles: { month: string; amount: number | null; changed: boolean; current: boolean }[];
  explanation: string;
  submitLabel: string;
}

/** Saisie française ou anglaise (`2 600,50`, `2600.5`) ; `null` si invalide. */
export function parseAmountInput(raw: string): number | null {
  const text = raw.replace(/\s/g, "").replace(",", ".");
  if (!/^\d+(\.\d*)?$|^\.\d+$/.test(text)) return null;
  const value = Number(text);
  return value <= 100_000_000 ? Math.round(value * 100) / 100 : null;
}

function changeFor(draft: BudgetChangeDraft, amount: number): BudgetStepChange {
  if (draft.mode === "correct") return { kind: "correctCurrent", amount };
  if (draft.mode === "edit") {
    return {
      kind: "editPeriod",
      startMonth: draft.startMonth,
      amount,
      ...(draft.startMonth !== null ? { newStartMonth: draft.month } : {}),
    };
  }
  return draft.when === "beginning"
    ? { kind: "fromBeginning", amount }
    : { kind: "fromMonth", month: draft.month, amount };
}

/** Ce que donnera le changement : mois touchés, phrase et libellé du bouton. */
export function previewBudgetChange(
  state: BudgetAxisState,
  draft: BudgetChangeDraft,
  amount: number | null,
  format: (amount: number) => string,
  itemId?: string,
): BudgetChangePreview {
  const before = budgetSteps(state, itemId);
  const now = currentBudgetMonth(state);
  const currentIndex = Math.max(stepIndexForMonth(before, now), 0);
  const change = amount === null ? null : changeFor(draft, amount);
  const mutation = change ? applyBudgetStepChange(state, change, itemId) : null;
  const applied = mutation !== null && !mutation.isNoOp;
  const steps = applied
    ? budgetSteps({ ...state, history: mutation.history, flat: flatAfter(state, mutation) }, itemId)
    : before;

  const shown = amount === null ? "…" : format(amount);
  const second = before[1]?.startMonth ?? null;
  let previousAmount: number;
  let anchor: string | null;
  let explanation: string;
  let submitLabel: string;

  if (draft.mode === "edit") {
    const index = Math.max(before.findIndex((step) => step.startMonth === draft.startMonth), 0);
    previousAmount = before[index]?.amount ?? 0;
    anchor = draft.startMonth === null ? null : draft.month;
    submitLabel = "Enregistrer la correction";
    if (anchor === null) {
      explanation = second
        ? `Du début à ${monthLong(addMonthsToKey(second, -1))} : ${shown}. Ensuite, rien ne change.`
        : `Tous les mois passent à ${shown}.`;
    } else {
      const previous = before[index - 1]?.amount;
      explanation =
        previous == null
          ? `${shown} dès ${monthLong(anchor)}.`
          : `${shown} dès ${monthLong(anchor)}. Avant, ${format(previous)} reste inchangé.`;
    }
  } else if (draft.mode === "correct") {
    const current = before[currentIndex];
    const end = stepEndMonth(before, currentIndex);
    previousAmount = current?.amount ?? 0;
    anchor = current?.startMonth ?? null;
    if (anchor === null) {
      submitLabel = "Corriger depuis le début";
      explanation = end
        ? `Du début à ${monthLong(end)} : ${shown}.`
        : `Tous les mois depuis le début passent à ${shown}.`;
    } else {
      submitLabel = `Corriger depuis ${monthLong(anchor)}`;
      explanation = `Dès ${monthLong(anchor)}, les mois passent à ${shown}. Ceux d’avant ne bougent pas.`;
    }
    if (end !== null) {
      explanation += ` Le changement ${ofMonth(addMonthsToKey(end, 1))} est conservé.`;
    }
  } else if (draft.when === "beginning") {
    previousAmount = before[0]?.amount ?? 0;
    anchor = null;
    if (second) {
      const last = addMonthsToKey(second, -1);
      submitLabel = `Appliquer du début à ${monthLong(last)}`;
      explanation =
        `Du début à ${monthLong(last)} : ${shown}. ` +
        (before.length > 2
          ? `Les changements suivants, dès ${monthLong(second)}, sont conservés.`
          : `Le changement ${ofMonth(second)} est conservé.`);
    } else {
      submitLabel = "Appliquer à tous les mois";
      explanation = `Tous les mois passent à ${shown}.`;
    }
  } else {
    anchor = draft.month;
    previousAmount = stepAmountForMonth(before, anchor) ?? 0;
    submitLabel = `Appliquer dès ${monthLong(anchor)}`;
    const priorMonth = addMonthsToKey(anchor, -1);
    const prior = stepAmountForMonth(before, priorMonth);
    const later = nextChangeMonth(before, anchor);
    explanation =
      (prior === null ? "" : `Jusqu’à ${monthLong(priorMonth)} : ${format(prior)}. `) +
      `Dès ${monthLong(anchor)} : ${shown}.` +
      (later ? ` Le changement ${ofMonth(later)} est conservé.` : "");
  }

  const firstTile =
    anchor !== null
      ? addMonthsToKey(anchor, -2)
      : second !== null
        ? addMonthsToKey(second, -3)
        : addMonthsToKey(now, -4);
  const tiles = Array.from({ length: 6 }, (_, i) => {
    const month = addMonthsToKey(firstTile, i);
    const value = stepAmountForMonth(steps, month);
    return {
      month,
      amount: value,
      changed: value !== stepAmountForMonth(before, month),
      current: month === now,
    };
  });

  return { change: applied ? change : null, steps, previousAmount, tiles, explanation, submitLabel };
}

function flatAfter(
  state: BudgetAxisState,
  mutation: ReturnType<typeof applyBudgetStepChange>,
): BudgetAxisState["flat"] {
  const { flat, category } = state;
  const items = mutation.flatItems ?? [];
  const detailed = mutation.flatDetailedEnabled ?? false;
  if (category === "income") return { ...flat, monthlyIncome: mutation.flatAmount };
  return category === "fixedCosts"
    ? { ...flat, fixedCosts: mutation.flatAmount, fixedCostsItems: items, fixedCostsDetailedEnabled: detailed }
    : { ...flat, monthlySavings: mutation.flatAmount, savingsItems: items, savingsDetailedEnabled: detailed };
}

/** Mois de début que le sélecteur autorise pour ce choix. */
export function draftMonthBounds(
  steps: BudgetStep[],
  draft: BudgetChangeDraft,
  currentMonth: string,
): { min: string; max: string } {
  const min = addMonthsToKey(currentMonth, -11);
  const max = addMonthsToKey(currentMonth, 12);
  if (draft.mode !== "edit" || draft.startMonth === null) return { min, max };
  const bounds = periodStartBounds(steps, steps.findIndex((s) => s.startMonth === draft.startMonth));
  const floor = addMonthsToKey(draft.startMonth, -24);
  return { min: bounds.min ?? (floor < min ? floor : min), max: bounds.max ?? max };
}

export interface BudgetRecentChange {
  itemId: string;
  name: string;
  month: string;
  from: number | null;
  to: number;
}

/** Derniers changements de tous les postes, du plus récent au plus ancien. */
export function recentChanges(
  state: BudgetAxisState,
  items: { id: string; name: string }[],
): BudgetRecentChange[] {
  return items
    .flatMap((item) =>
      budgetSteps(state, item.id).map((step, index, steps) => ({
        itemId: item.id,
        name: item.name,
        month: step.startMonth,
        from: index === 0 ? null : steps[index - 1].amount,
        to: step.amount ?? 0,
      })),
    )
    .filter((entry): entry is BudgetRecentChange => entry.month !== null)
    .sort((a, b) => b.month.localeCompare(a.month));
}
