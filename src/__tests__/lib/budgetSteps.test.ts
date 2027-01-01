import {
  activeItems,
  applyBudgetItemList,
  applyBudgetStepChange,
  budgetSteps,
  periodStartBounds,
  settingsPatchFromStepMutation,
  settingsSnapshot,
  settingsWithActiveAmounts,
  stepAmountForMonth,
  stepEndMonth,
  type BudgetAxisState,
  type BudgetStepChange,
} from "@/lib/budgetSteps";
import { resolveVersionAmount, type FlatBudgetState } from "@/lib/budgetVersion";
import { sanitizeBudgetVersionHistory } from "@/lib/settingsService";
import { DEFAULT_USER_SETTINGS, type BudgetVersionEntry, type BudgetVersionItem } from "@/types/settings";

jest.mock("@/lib/firebase", () => ({ db: {}, auth: {} }));

const TODAY = "2027-01-01";

const flat = (over: Partial<FlatBudgetState> = {}): FlatBudgetState => ({
  monthlyIncome: 2450,
  fixedCosts: 0,
  monthlySavings: 0,
  fixedCostsDetailedEnabled: false,
  savingsDetailedEnabled: false,
  fixedCostsItems: [],
  savingsItems: [],
  earliestKnownDate: null,
  ...over,
});

const income = (id: string, startDate: string, endDate: string | null, amount: number): BudgetVersionEntry => ({
  id, startDate, endDate, amount, updatedAt: "2026-01-01T00:00:00.000Z",
});

/** 2 300 € jusqu'en mars, 2 380 € dès avril, 2 450 € dès septembre 2026. */
const salary = (over: Partial<BudgetAxisState> = {}): BudgetAxisState => ({
  category: "income",
  history: [
    income("a", "0001-01-01", "2026-03-31", 2300),
    income("b", "2026-04-01", "2026-08-31", 2380),
    income("c", "2026-09-01", null, 2450),
  ],
  flat: flat(),
  today: TODAY,
  ...over,
});

const line = (id: string, amount: number, order = 0): BudgetVersionItem => ({ id, name: id, amount, order });
const costs = (id: string, startDate: string, endDate: string | null, items: BudgetVersionItem[]): BudgetVersionEntry => ({
  id, startDate, endDate, items,
  total: items.reduce((sum, item) => sum + item.amount, 0),
  detailedEnabled: true,
  updatedAt: "2026-01-01T00:00:00.000Z",
});

/** Loyer 780 puis 795 dès juillet ; assurance 45 ajoutée en mai. */
const bills = (over: Partial<BudgetAxisState> = {}): BudgetAxisState => {
  const now = [line("loyer", 795), line("assurance", 45, 1)];
  return {
    category: "fixedCosts",
    history: [
      costs("a", "0001-01-01", "2026-04-30", [line("loyer", 780)]),
      costs("b", "2026-05-01", "2026-06-30", [line("loyer", 780), line("assurance", 45, 1)]),
      costs("c", "2026-07-01", null, now),
    ],
    flat: flat({ fixedCosts: 840, fixedCostsDetailedEnabled: true, fixedCostsItems: now }),
    today: TODAY,
    ...over,
  };
};

const pairs = (state: BudgetAxisState, itemId?: string) =>
  budgetSteps(state, itemId).map((step) => [step.startMonth, step.amount]);

const after = (state: BudgetAxisState, change: BudgetStepChange, itemId?: string) => {
  const result = applyBudgetStepChange(state, change, itemId);
  const next: BudgetAxisState = {
    ...state,
    history: result.history,
    flat: {
      ...state.flat,
      ...(state.category === "income"
        ? { monthlyIncome: result.flatAmount }
        : {
            fixedCosts: result.flatAmount,
            fixedCostsDetailedEnabled: result.flatDetailedEnabled ?? false,
            fixedCostsItems: result.flatItems ?? [],
          }),
    },
  };
  // Tout ce qui est écrit doit rester lisible par le sanitizer de production.
  expect(sanitizeBudgetVersionHistory(result.history)).toEqual(result.history);
  result.history.forEach((version, i) => {
    expect(version.endDate === null).toBe(i === result.history.length - 1);
  });
  return { result, next };
};

describe("budgetSteps — lecture", () => {
  it("lit les paliers d'un historique existant", () => {
    expect(pairs(salary())).toEqual([[null, 2300], ["2026-04", 2380], ["2026-09", 2450]]);
  });

  it("document d'avant les historiques : un seul palier, le montant plat", () => {
    expect(pairs(salary({ history: [] }))).toEqual([[null, 2450]]);
  });

  it("deux versions du même mois ne font qu'un palier, celui du dernier jour", () => {
    const state = salary({
      history: [
        income("a", "0001-01-01", "2026-09-09", 2300),
        income("b", "2026-09-10", "2026-09-14", 9999),
        income("c", "2026-09-15", null, 2450),
      ],
    });
    expect(pairs(state)).toEqual([[null, 2300], ["2026-09", 2450]]);
  });

  it("comble un trou comme le fait la lecture mensuelle", () => {
    const history = [income("a", "2026-01-01", "2026-03-31", 2300), income("c", "2026-09-01", null, 2450)];
    const steps = budgetSteps(salary({ history }));
    for (const month of ["2025-06", "2026-02", "2026-06", "2026-10"]) {
      expect(stepAmountForMonth(steps, month)).toBe(resolveVersionAmount(history, 0, month));
    }
  });

  it("un poste ajouté en cours de route commence à son ajout", () => {
    expect(pairs(bills(), "assurance")).toEqual([["2026-05", 45]]);
    expect(pairs(bills(), "loyer")).toEqual([[null, 780], ["2026-07", 795]]);
    expect(stepAmountForMonth(budgetSteps(bills(), "assurance"), "2026-01")).toBeNull();
  });

  it("ignore pour un poste les périodes non détaillées", () => {
    const state = bills();
    state.history[1] = { ...state.history[1], detailedEnabled: false };
    expect(pairs(state, "loyer")).toEqual([[null, 780], ["2026-07", 795]]);
  });

  it("donne la fin d'un palier et les bornes de déplacement", () => {
    const steps = budgetSteps(salary());
    expect(stepEndMonth(steps, 0)).toBe("2026-03");
    expect(stepEndMonth(steps, 2)).toBeNull();
    expect(periodStartBounds(steps, 1)).toEqual({ min: null, max: "2026-08" });
    expect(periodStartBounds(steps, 2)).toEqual({ min: "2026-05", max: null });
  });
});

describe("« Le montant change »", () => {
  it("ce mois-ci : le passé garde l'ancien montant, les valeurs plates suivent", () => {
    const { result, next } = after(salary(), { kind: "fromMonth", month: "2027-01", amount: 2600 });
    expect(pairs(next)).toEqual([[null, 2300], ["2026-04", 2380], ["2026-09", 2450], ["2027-01", 2600]]);
    expect(result.flatAmount).toBe(2600);
  });

  it("un mois futur : les valeurs plates restent au montant d'aujourd'hui", () => {
    const { result, next } = after(salary(), { kind: "fromMonth", month: "2027-03", amount: 2600 });
    expect(pairs(next).slice(-2)).toEqual([["2026-09", 2450], ["2027-03", 2600]]);
    expect(result.flatAmount).toBe(2450);
  });

  it("un mois passé : le changement suivant est conservé", () => {
    const { next } = after(salary(), { kind: "fromMonth", month: "2026-06", amount: 2400 });
    expect(pairs(next)).toEqual([[null, 2300], ["2026-04", 2380], ["2026-06", 2400], ["2026-09", 2450]]);
  });

  it("le mois d'un changement existant : il est remplacé", () => {
    const { next } = after(salary(), { kind: "fromMonth", month: "2026-09", amount: 2500 });
    expect(pairs(next)).toEqual([[null, 2300], ["2026-04", 2380], ["2026-09", 2500]]);
  });

  it("revenir au montant précédent efface le changement au lieu de le doubler", () => {
    const { next } = after(salary(), { kind: "fromMonth", month: "2026-09", amount: 2380 });
    expect(pairs(next)).toEqual([[null, 2300], ["2026-04", 2380]]);
  });

  it("sans historique : crée « avant » et « après », sans toucher au passé", () => {
    const state = salary({ history: [], flat: flat({ earliestKnownDate: "2026-05-12" }) });
    const { result, next } = after(state, { kind: "fromMonth", month: "2027-01", amount: 2600 });
    expect(pairs(next)).toEqual([[null, 2450], ["2027-01", 2600]]);
    expect(result.history[0]).toMatchObject({ startDate: "2026-05-12", endDate: "2026-12-31", amount: 2450 });
  });

  it("avant la création du compte : le montant d'avant reste connu", () => {
    const state = salary({ history: [], flat: flat({ earliestKnownDate: "2026-12-20" }) });
    const { next } = after(state, { kind: "fromMonth", month: "2026-10", amount: 2600 });
    expect(pairs(next)).toEqual([[null, 2450], ["2026-10", 2600]]);
  });

  it("ne fait rien quand le montant est identique ou invalide", () => {
    for (const amount of [2450, -1, NaN]) {
      const result = applyBudgetStepChange(salary(), { kind: "fromMonth", month: "2027-01", amount });
      expect(result.isNoOp).toBe(true);
      expect(result.history).toEqual(salary().history);
    }
  });
});

describe("« Depuis le début »", () => {
  it("écrase le montant de départ jusqu'au changement suivant, et lui seul", () => {
    const { next } = after(salary(), { kind: "fromBeginning", amount: 2250 });
    expect(pairs(next)).toEqual([[null, 2250], ["2026-04", 2380], ["2026-09", 2450]]);
  });

  it("sans autre changement : tous les mois, et le document reste sans historique", () => {
    const { result, next } = after(salary({ history: [] }), { kind: "fromBeginning", amount: 2600 });
    expect(pairs(next)).toEqual([[null, 2600]]);
    expect(result.history).toEqual([]);
    expect(result.flatAmount).toBe(2600);
    expect(result.isNoOp).toBe(false);
  });
});

describe("corriger et modifier une période", () => {
  it("corrige la période en cours sans toucher aux précédentes", () => {
    const { next } = after(salary(), { kind: "correctCurrent", amount: 2460 });
    expect(pairs(next)).toEqual([[null, 2300], ["2026-04", 2380], ["2026-09", 2460]]);
  });

  it("corrige la période en cours sans toucher à un changement programmé", () => {
    const planned = after(salary(), { kind: "fromMonth", month: "2027-03", amount: 2600 }).next;
    const { next } = after(planned, { kind: "correctCurrent", amount: 2460 });
    expect(pairs(next).slice(-2)).toEqual([["2026-09", 2460], ["2027-03", 2600]]);
  });

  it("modifie le montant et avance le début d'une période passée", () => {
    const { next } = after(salary(), { kind: "editPeriod", startMonth: "2026-04", newStartMonth: "2026-02", amount: 2390 });
    expect(pairs(next)).toEqual([[null, 2300], ["2026-02", 2390], ["2026-09", 2450]]);
  });

  it("recule le début : la période précédente s'allonge", () => {
    const { next } = after(salary(), { kind: "editPeriod", startMonth: "2026-04", newStartMonth: "2026-06", amount: 2380 });
    expect(pairs(next)).toEqual([[null, 2300], ["2026-06", 2380], ["2026-09", 2450]]);
  });

  it("refuse de faire passer une période au-delà de ses voisines", () => {
    for (const newStartMonth of ["2026-04", "2026-03"]) {
      expect(applyBudgetStepChange(salary(), { kind: "editPeriod", startMonth: "2026-09", newStartMonth, amount: 1 }).isNoOp).toBe(true);
    }
  });

  it("supprime un changement : le montant précédent reprend", () => {
    const { result, next } = after(salary(), { kind: "removePeriod", startMonth: "2026-09" });
    expect(pairs(next)).toEqual([[null, 2300], ["2026-04", 2380]]);
    expect(result.flatAmount).toBe(2380);
  });

  it("garde une version quand le dernier changement disparaît (l'historique ne se vide jamais)", () => {
    const state = salary({ history: salary().history.slice(0, 1).concat(income("b", "2026-04-01", null, 2450)) });
    const { result } = after(state, { kind: "removePeriod", startMonth: "2026-04" });
    expect(result.history).toHaveLength(1);
  });

  it("une période inconnue (modifiée ailleurs) n'écrit rien", () => {
    expect(applyBudgetStepChange(salary(), { kind: "removePeriod", startMonth: "2026-05" }).isNoOp).toBe(true);
    expect(applyBudgetStepChange(salary(), { kind: "editPeriod", startMonth: "2026-05", amount: 3 }).isNoOp).toBe(true);
  });
});

describe("un poste détaillé", () => {
  it("change un poste sans toucher aux autres ni aux mois passés", () => {
    const { result, next } = after(bills(), { kind: "fromMonth", month: "2027-01", amount: 820 }, "loyer");
    expect(pairs(next, "loyer")).toEqual([[null, 780], ["2026-07", 795], ["2027-01", 820]]);
    expect(pairs(next, "assurance")).toEqual([["2026-05", 45]]);
    expect(pairs(next)).toEqual([[null, 780], ["2026-05", 825], ["2026-07", 840], ["2027-01", 865]]);
    expect(result.flatAmount).toBe(865);
    expect(result.flatItems?.map((item) => item.amount)).toEqual([820, 45]);
    expect(result.flatDetailedEnabled).toBe(true);
  });

  it("« depuis le début » s'arrête au changement du poste, pas à ceux des autres postes", () => {
    const { next } = after(bills(), { kind: "fromBeginning", amount: 760 }, "loyer");
    expect(pairs(next, "loyer")).toEqual([[null, 760], ["2026-07", 795]]);
  });

  it("« depuis le début » étend aux premiers mois un poste ajouté plus tard", () => {
    const { next } = after(bills(), { kind: "fromBeginning", amount: 45 }, "assurance");
    expect(pairs(next, "assurance")).toEqual([[null, 45]]);
    expect(pairs(next)).toEqual([[null, 825], ["2026-07", 840]]);
  });

  it("supprime un changement de poste ; l'ajout du poste, lui, ne se supprime pas", () => {
    const { next } = after(bills(), { kind: "removePeriod", startMonth: "2026-07" }, "loyer");
    expect(pairs(next, "loyer")).toEqual([[null, 780]]);
    expect(applyBudgetStepChange(bills(), { kind: "removePeriod", startMonth: "2026-05" }, "assurance").isNoOp).toBe(true);
  });

  it("déplace le mois d'ajout d'un poste", () => {
    const { next } = after(bills(), { kind: "editPeriod", startMonth: "2026-05", newStartMonth: "2026-06", amount: 45 }, "assurance");
    expect(pairs(next, "assurance")).toEqual([["2026-06", 45]]);
  });

  it("un poste inconnu n'écrit rien", () => {
    expect(applyBudgetStepChange(bills(), { kind: "fromBeginning", amount: 5 }, "x").isNoOp).toBe(true);
  });

  it("charges détaillées sans historique (ancien document)", () => {
    const state = bills({ history: [] });
    const { next } = after(state, { kind: "fromMonth", month: "2027-01", amount: 50 }, "assurance");
    expect(pairs(next, "assurance")).toEqual([[null, 45], ["2027-01", 50]]);
    expect(pairs(next, "loyer")).toEqual([[null, 795]]);
  });
});

describe("liste des postes", () => {
  it("ajoute un poste dès ce mois-ci, y compris dans un changement programmé", () => {
    const planned = after(bills(), { kind: "fromMonth", month: "2027-03", amount: 900 }, "loyer").next;
    const result = applyBudgetItemList(planned, [...activeItems(planned), line("eau", 30)]);
    const next = { ...planned, history: result.history };
    expect(pairs(next, "eau")).toEqual([["2027-01", 30]]);
    expect(pairs(next, "loyer").slice(-1)).toEqual([["2027-03", 900]]);
    expect(pairs(next).slice(-2)).toEqual([["2027-01", 870], ["2027-03", 975]]);
  });

  it("retire un poste dès ce mois-ci et garde son passé", () => {
    const result = applyBudgetItemList(bills(), [line("loyer", 795)]);
    const next = { ...bills(), history: result.history };
    expect(pairs(next).slice(-2)).toEqual([["2026-07", 840], ["2027-01", 795]]);
    expect(result.flatItems).toHaveLength(1);
  });

  it("renomme partout et ne modifie aucun montant", () => {
    const result = applyBudgetItemList(bills(), [
      { ...line("loyer", 1), name: "Appartement" },
      line("assurance", 45, 1),
    ]);
    expect(result.history.map((v) => v.items?.[0].name)).toEqual(["Appartement", "Appartement", "Appartement"]);
    expect(pairs({ ...bills(), history: result.history })).toEqual(pairs(bills()));
  });

  it("retirer le dernier poste quitte le mode détaillé", () => {
    const result = applyBudgetItemList(bills(), []);
    expect(result.flatDetailedEnabled).toBe(false);
    expect(result.flatAmount).toBe(0);
  });

  it("sans modification, et pour le salaire, n'écrit rien", () => {
    expect(applyBudgetItemList(bills(), activeItems(bills())).isNoOp).toBe(true);
    expect(applyBudgetItemList(salary(), []).isNoOp).toBe(true);
  });
});

describe("mois budgétaire personnalisé", () => {
  const config = { enabled: true, startDay: 25, overrides: {} };

  it("date le changement du jour de paie du budget", () => {
    const state = salary({ config, history: [], today: "2027-01-10" });
    const { result, next } = after(state, { kind: "fromMonth", month: "2026-12", amount: 2600 });
    expect(result.history[1].startDate).toBe("2026-12-25");
    expect(pairs(next)).toEqual([[null, 2450], ["2026-12", 2600]]);
    // Le 10 janvier appartient encore au mois budgétaire de décembre.
    expect(result.flatAmount).toBe(2600);
  });

  it("un changement daté du 1er (ancien format) reste dans son mois budgétaire", () => {
    expect(pairs(salary({ config }))).toEqual([[null, 2300], ["2026-03", 2380], ["2026-08", 2450]]);
  });
});

describe("écriture des réglages", () => {
  const legacy = { ...DEFAULT_USER_SETTINGS, monthlyIncome: 2450, fixedCosts: 840, monthlySavings: 100 };

  it("n'écrit que les champs de l'axe modifié", () => {
    const result = applyBudgetStepChange(bills(), { kind: "correctCurrent", amount: 800 }, "loyer");
    expect(Object.keys(settingsPatchFromStepMutation(result, "fixedCosts")).sort()).toEqual(
      ["fixedCosts", "fixedCostsDetailedEnabled", "fixedCostsHistory", "fixedCostsItems"],
    );
    expect(Object.keys(settingsPatchFromStepMutation(result, "savings")).sort()).toEqual(
      ["monthlySavings", "savingsDetailedEnabled", "savingsHistory", "savingsItems"],
    );
    expect(Object.keys(settingsSnapshot(legacy, "savings")).sort()).toEqual(
      ["monthlySavings", "savingsDetailedEnabled", "savingsHistory", "savingsItems"],
    );
    expect(settingsSnapshot(legacy, "income")).toEqual({ incomeHistory: [], monthlyIncome: 2450 });
    expect(settingsSnapshot(legacy, "fixedCosts")).toMatchObject({ fixedCostsHistory: [], fixedCosts: 840 });
  });

  it("un changement programmé devenu effectif s'affiche sans attendre une écriture", () => {
    const planned = after(salary(), { kind: "fromMonth", month: "2027-03", amount: 2600 }).result;
    const settings = { ...legacy, incomeHistory: planned.history };
    expect(settingsWithActiveAmounts(settings, "2027-02-28").monthlyIncome).toBe(2450);
    expect(settingsWithActiveAmounts(settings, "2027-03-01").monthlyIncome).toBe(2600);
    expect(settingsWithActiveAmounts(legacy, TODAY)).toEqual(legacy);
  });

  it("aligne aussi charges et épargne détaillées", () => {
    const history = bills().history;
    const next = settingsWithActiveAmounts({ ...legacy, fixedCostsHistory: history, savingsHistory: history }, "2026-05-10");
    expect(next).toMatchObject({ fixedCosts: 825, monthlySavings: 825, savingsDetailedEnabled: true });
    expect(next.fixedCostsItems).toHaveLength(2);
  });
});
