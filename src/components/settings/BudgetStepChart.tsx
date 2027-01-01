"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { addMonthsToKey } from "@/lib/budgetMonth";
import type { BudgetStep } from "@/lib/budgetSteps";
import { monthShort, sparklinePath, stepChartGeometry } from "@/lib/budgetStepsView";

const DEFAULT_WIDTH = 560;
const HEIGHT = 200;

interface BudgetStepChartProps {
  amountFor: (month: string) => number;
  currentMonth: string;
  format: (amount: number) => string;
  /** Avec `onSelect`, chaque période de la courbe ouvre sa correction. */
  steps?: BudgetStep[];
  onSelect?: (step: BudgetStep) => void;
}

/** Courbe en paliers : 12 mois passés, puis 3 mois à venir en pointillés. */
export default function BudgetStepChart({
  amountFor,
  currentMonth,
  format,
  steps = [],
  onSelect,
}: BudgetStepChartProps) {
  // Dessiner à la largeur réelle garde les textes lisibles sur un téléphone.
  const frameRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  useEffect(() => {
    if (!frameRef.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setWidth(Math.round(entry.contentRect.width));
    });
    observer.observe(frameRef.current);
    return () => observer.disconnect();
  }, []);

  const chart = useMemo(
    () => stepChartGeometry(amountFor, currentMonth, width, HEIGHT),
    [amountFor, currentMonth, width],
  );
  const first = chart.months[0];
  const end = addMonthsToKey(chart.months[chart.months.length - 1], 1);
  const columnOf = (month: string) => chart.months.filter((key) => key < month).length;

  return (
    <div ref={frameRef} className="relative">
      <svg
        role="img"
        aria-label={`Montant mois par mois, de ${monthShort(first)} à ${monthShort(
          chart.months[chart.months.length - 1],
        )}`}
        viewBox={`0 0 ${width} ${HEIGHT}`}
        className="block w-full overflow-visible"
        height={HEIGHT}
      >
        <line
          x1={chart.futureX} x2={chart.futureX} y1={0} y2={HEIGHT - 26}
          className="stroke-app-text-secondary" strokeWidth={1} strokeDasharray="3 4"
        />
        <text x={chart.futureX + 5} y={11} fontSize={12} className="fill-app-text-secondary">
          À venir
        </text>
        <path
          d={chart.future} fill="none" strokeWidth={2.5} strokeDasharray="2 6" strokeLinecap="round"
          className="stroke-app-accent"
        />
        <path
          d={chart.past} fill="none" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round"
          className="stroke-app-accent"
        />
        {chart.dots.map((dot) => (
          <circle
            key={dot.x} cx={dot.x} cy={dot.y} r={5} strokeWidth={2}
            className="fill-app-accent stroke-app-surface"
          />
        ))}
        {chart.labels.map((label) => {
          const right = label.x > width - 70;
          return (
            <text
              key={label.x} x={right ? width : label.x} y={label.y} fontSize={13} fontWeight={600}
              textAnchor={right ? "end" : "start"} className="fill-app-text"
            >
              {format(label.amount)}
            </text>
          );
        })}
        {chart.ticks.map((tick) => (
          <text
            key={tick.x} x={tick.x} y={HEIGHT - 6} fontSize={12} textAnchor="middle"
            className="fill-app-text-secondary"
          >
            {tick.label}
          </text>
        ))}
      </svg>
      {onSelect &&
        steps.map((step, index) => {
          const from = step.startMonth && step.startMonth > first ? step.startMonth : first;
          const until = steps[index + 1]?.startMonth ?? end;
          const span = columnOf(until) - columnOf(from);
          if (span <= 0 || from >= end) return null;
          return (
            <button
              key={step.startMonth ?? "debut"}
              type="button"
              // L'historique propose la même action au clavier, en clair.
              tabIndex={-1}
              aria-hidden="true"
              title={`Corriger la période à ${format(step.amount ?? 0)}`}
              onClick={() => onSelect(step)}
              className="absolute bottom-7 top-0 cursor-pointer rounded-lg hover:bg-amber-500/10"
              style={{
                left: `${(columnOf(from) / chart.months.length) * 100}%`,
                width: `${(span / chart.months.length) * 100}%`,
              }}
            />
          );
        })}
    </div>
  );
}

/** Mini-courbe des 12 derniers mois. */
export function BudgetSparkline({
  amountFor,
  currentMonth,
}: Pick<BudgetStepChartProps, "amountFor" | "currentMonth">) {
  return (
    <svg
      aria-hidden="true" width={56} height={28} viewBox="0 0 72 28" fill="none" strokeWidth={2.5}
      className="shrink-0 stroke-app-accent"
    >
      <path d={sparklinePath(amountFor, currentMonth)} />
    </svg>
  );
}
