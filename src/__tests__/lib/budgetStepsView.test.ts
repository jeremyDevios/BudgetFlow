import type { BudgetAxisState } from "@/lib/budgetSteps";
import { budgetSteps } from "@/lib/budgetSteps";
import {
  customMonthRange,
  draftMonthBounds,
  historyRows,
  nextChangeMonth,
  ofMonth,
  parseAmountInput,
  previewBudgetChange,
  recentChanges,
  sinceLabel,
  sparklinePath,
  stepChartGeometry,
  type BudgetChangeDraft,
} from "@/lib/budgetStepsView";

const euros = (value: number) => `${value} €`;
const entry = (id: string, startDate: string, endDate: string | null, amount: number) => ({
  id, startDate, endDate, amount, updatedAt: "2026-01-01T00:00:00.000Z",
});
const state: BudgetAxisState = {
  category: "income",
  history: [
    entry("a", "0001-01-01", "2026-03-31", 2300),
    entry("b", "2026-04-01", "2026-08-31", 2380),
    entry("c", "2026-09-01", null, 2450),
  ],
  flat: {
    monthlyIncome: 2450, fixedCosts: 0, monthlySavings: 0,
    fixedCostsDetailedEnabled: false, savingsDetailedEnabled: false,
    fixedCostsItems: [], savingsItems: [], earliestKnownDate: null,
  },
  today: "2027-01-01",
};
const steps = budgetSteps(state);
const preview = (draft: BudgetChangeDraft, amount: number | null, of = state) =>
  previewBudgetChange(of, draft, amount, euros);

describe("libellés", () => {
  it("accorde « de » et « d’ »", () => {
    expect(ofMonth("2026-04")).toBe("d’avril 2026");
    expect(ofMonth("2026-09")).toBe("de septembre 2026");
  });

  it("donne les dates d'un mois budgétaire décalé", () => {
    const config = { enabled: true, startDay: 25, overrides: {} };
    expect(customMonthRange("2027-01", config)).toBe("du 25 janv. au 24 févr.");
    expect(customMonthRange("2027-01", { ...config, enabled: false })).toBeNull();
    expect(customMonthRange("2027-01", { ...config, overrides: { "2027-02": 1 } })).toBe("du 25 à fin janv.");
  });

  it("situe le montant en cours et le prochain changement", () => {
    expect(sinceLabel(steps, "2027-01")).toBe("Depuis sept. 2026");
    expect(sinceLabel(steps, "2026-01")).toBe("Depuis le début");
    expect(sinceLabel([{ startMonth: "2027-03", startDate: "2027-03-01", amount: 5 }], "2027-01")).toBe("Dès mars 2027");
    expect(sinceLabel([], "2027-01")).toBe("");
    expect(nextChangeMonth(steps, "2026-05")).toBe("2026-09");
    expect(nextChangeMonth(steps, "2027-01")).toBeNull();
  });

  it("lit les saisies françaises et refuse le reste", () => {
    expect(parseAmountInput("2 600,50")).toBe(2600.5);
    expect(parseAmountInput("2600.5")).toBe(2600.5);
    for (const raw of ["", "-3", "abc", "1,2,3", "999999999999"]) expect(parseAmountInput(raw)).toBeNull();
  });
});

describe("historique", () => {
  it("liste du plus récent au plus ancien, avec les écarts", () => {
    expect(historyRows(steps, "2027-01")).toEqual([
      { startMonth: "2026-09", amount: 2450, delta: 70, period: "sept. 2026 → aujourd’hui", status: "current" },
      { startMonth: "2026-04", amount: 2380, delta: 80, period: "avr. 2026 → août 2026", status: null },
      { startMonth: null, amount: 2300, delta: null, period: "Jusqu’à mars 2026", status: null },
    ]);
  });

  it("signale un changement programmé et une période d'un seul mois", () => {
    const rows = historyRows(
      [
        { startMonth: null, startDate: null, amount: 1 },
        { startMonth: "2026-12", startDate: "2026-12-01", amount: 2 },
        { startMonth: "2027-01", startDate: "2027-01-01", amount: 3 },
      ],
      "2026-12",
    );
    expect(rows.map((row) => [row.period, row.status])).toEqual([
      ["À partir de janv. 2027", "planned"],
      ["déc. 2026", "current"],
      ["Jusqu’à nov. 2026", null],
    ]);
    expect(historyRows([{ startMonth: null, startDate: null, amount: 1 }], "2027-01")[0].period).toBe("Depuis le début");
  });
});

describe("courbe", () => {
  const amountFor = (month: string) => (month < "2026-04" ? 2300 : month < "2026-09" ? 2380 : 2450);

  it("trace des paliers, sans pente, sur 12 mois passés et 3 à venir", () => {
    const chart = stepChartGeometry(amountFor, "2027-01", 300, 180);
    expect(chart.months[0]).toBe("2026-02");
    expect(chart.months).toHaveLength(15);
    expect(chart.past).toMatch(/^M0 [\d.]+(V[\d.]+H[\d.]+){12}$/);
    expect(chart.future).toMatch(/^M240 [\d.]+(V[\d.]+H[\d.]+){3}$/);
    expect(chart.dots).toHaveLength(2);
    expect(chart.labels.map((label) => label.amount)).toEqual([2300, 2380, 2450]);
    expect(chart.ticks).toHaveLength(5);
  });

  it("supporte un montant constant, même nul", () => {
    for (const value of [0, 500]) {
      const chart = stepChartGeometry(() => value, "2027-01", 300, 180);
      expect(chart.past + chart.future).not.toContain("NaN");
      expect(chart.dots).toEqual([]);
    }
    expect(sparklinePath(() => 5, "2027-01")).toContain("M0 14.0H6");
    expect(sparklinePath(amountFor, "2027-01")).not.toContain("NaN");
  });
});

describe("aperçu du formulaire", () => {
  it("ce mois-ci", () => {
    const result = preview({ mode: "change", when: "thisMonth", month: "2027-01" }, 2600);
    expect(result.change).toEqual({ kind: "fromMonth", month: "2027-01", amount: 2600 });
    expect(result.previousAmount).toBe(2450);
    expect(result.explanation).toBe("Jusqu’à décembre 2026 : 2450 €. Dès janvier 2027 : 2600 €.");
    expect(result.submitLabel).toBe("Appliquer dès janvier 2027");
    expect(result.tiles.map((tile) => tile.changed)).toEqual([false, false, true, true, true, true]);
    expect(result.tiles[2]).toEqual({ month: "2027-01", amount: 2600, changed: true, current: true });
  });

  it("un mois passé annonce que le changement suivant est conservé", () => {
    const result = preview({ mode: "change", when: "otherMonth", month: "2026-02" }, 2310);
    expect(result.explanation).toContain("Le changement d’avril 2026 est conservé.");
  });

  it("depuis le début, avec puis sans changement suivant", () => {
    const draft: BudgetChangeDraft = { mode: "change", when: "beginning", month: "2027-01" };
    const result = preview(draft, 2250);
    expect(result.previousAmount).toBe(2300);
    expect(result.submitLabel).toBe("Appliquer du début à mars 2026");
    expect(result.explanation).toBe(
      "Du début à mars 2026 : 2250 €. Les changements suivants, dès avril 2026, sont conservés.",
    );
    const two = { ...state, history: [state.history[0], { ...state.history[1], endDate: null }] };
    expect(preview(draft, 2250, two).explanation).toContain("Le changement d’avril 2026 est conservé.");
    const one = preview(draft, 2250, { ...state, history: [] });
    expect(one.submitLabel).toBe("Appliquer à tous les mois");
    expect(one.steps).toEqual([{ startMonth: null, startDate: null, amount: 2250 }]);
  });

  it("correction de la période en cours", () => {
    const result = preview({ mode: "correct" }, 2460);
    expect(result.submitLabel).toBe("Corriger depuis septembre 2026");
    expect(result.explanation).toBe(
      "Dès septembre 2026, les mois passent à 2460 €. Ceux d’avant ne bougent pas.",
    );
    expect(preview({ mode: "correct" }, 2460, { ...state, history: [] }).submitLabel).toBe("Corriger depuis le début");
    const past = preview({ mode: "correct" }, 2460, { ...state, today: "2026-05-10" });
    expect(past.explanation).toContain("Le changement de septembre 2026 est conservé.");
    expect(preview({ mode: "correct" }, 1, { ...state, today: "2026-01-10" }).explanation).toContain("Du début à mars 2026");
  });

  it("modification d'une période de l'historique", () => {
    const moved = preview({ mode: "edit", startMonth: "2026-04", month: "2026-02" }, 2380);
    expect(moved.change).toMatchObject({ kind: "editPeriod", newStartMonth: "2026-02" });
    expect(moved.explanation).toBe("2380 € dès février 2026. Avant, 2300 € reste inchangé.");
    const first = preview({ mode: "edit", startMonth: null, month: "2027-01" }, 2310);
    expect(first.change).toEqual({ kind: "editPeriod", startMonth: null, amount: 2310 });
    expect(first.explanation).toContain("Du début à mars 2026");
    expect(preview({ mode: "edit", startMonth: null, month: "2027-01" }, 5, { ...state, history: [] }).explanation).toBe("Tous les mois passent à 5 €.");
  });

  it("rien à enregistrer si la saisie est vide ou identique", () => {
    const draft: BudgetChangeDraft = { mode: "change", when: "thisMonth", month: "2027-01" };
    expect(preview(draft, null)).toMatchObject({ change: null, steps });
    expect(preview(draft, 2450).change).toBeNull();
  });

  it("borne le mois de début entre les périodes voisines", () => {
    expect(draftMonthBounds(steps, { mode: "edit", startMonth: "2026-09", month: "2026-09" }, "2027-01")).toEqual({ min: "2026-05", max: "2028-01" });
    expect(draftMonthBounds(steps, { mode: "edit", startMonth: "2026-04", month: "2026-04" }, "2027-01")).toEqual({ min: "2024-04", max: "2026-08" });
    expect(draftMonthBounds(steps, { mode: "correct" }, "2027-01")).toEqual({ min: "2026-02", max: "2028-01" });
  });
});

it("rassemble les changements de tous les postes", () => {
  const items = (rent: number, more: { id: string; name: string; amount: number }[] = []) =>
    [{ id: "loyer", name: "Loyer", amount: rent }, ...more];
  const version = (id: string, startDate: string, endDate: string | null, list: ReturnType<typeof items>) => ({
    id, startDate, endDate, items: list, detailedEnabled: true,
    total: list.reduce((sum, item) => sum + item.amount, 0), updatedAt: "2026-01-01T00:00:00.000Z",
  });
  const box = { id: "box", name: "Internet", amount: 30 };
  const costs: BudgetAxisState = {
    ...state,
    category: "fixedCosts",
    history: [
      version("a", "0001-01-01", "2026-04-30", items(780)),
      version("b", "2026-05-01", "2026-06-30", items(780, [box])),
      version("c", "2026-07-01", null, items(795, [box])),
    ],
  };
  expect(recentChanges(costs, items(795, [box]))).toEqual([
    { itemId: "loyer", name: "Loyer", month: "2026-07", from: 780, to: 795 },
    { itemId: "box", name: "Internet", month: "2026-05", from: null, to: 30 },
  ]);
  const draft: BudgetChangeDraft = { mode: "edit", startMonth: "2026-05", month: "2026-05" };
  expect(previewBudgetChange(costs, draft, 35, euros, "box")).toMatchObject({
    previousAmount: 30,
    explanation: "35 € dès mai 2026.",
  });
});
