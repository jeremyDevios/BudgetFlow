/**
 * Paliers mensuels d'un montant de budget (salaire, charges fixes, épargne, ou
 * un seul poste) et les modifications que l'utilisateur peut y apporter.
 *
 * Les historiques stockés (`incomeHistory`, `fixedCostsHistory`,
 * `savingsHistory`) ne changent pas de format : ce module les lit comme une
 * suite de paliers (« 2 300 € jusqu'en mars, 2 380 € dès avril… ») et n'écrit
 * que des versions valides pour les anciens clients web et iOS.
 *
 * Toutes les modifications reposent sur une seule opération : « peindre » un
 * montant entre deux jours, sans toucher au reste. Un poste détaillé se modifie
 * donc sans altérer les autres postes, et un changement programmé survit à une
 * correction du passé.
 *
 * Miroir iOS : `BudgetStepEngine.swift`. Garder les deux alignés.
 */

import {
  addMonthsToKey,
  budgetMonthKeyForDate,
  DEFAULT_CUSTOM_MONTH_CONFIG,
  periodStartKey,
  type CustomMonthConfig,
} from "@/lib/budgetMonth";
import {
  amountFieldFor,
  capped,
  coalesce,
  contentEquals,
  dayBefore,
  flatAmount,
  flatContent,
  flatDetailedEnabled,
  flatItems,
  freshId,
  historyFieldFor,
  itemsEqual,
  makeVersion,
  resolveVersion,
  SENTINEL_START_DATE,
  versionAmount,
  type BudgetCategory,
  type DesiredContent,
  type FlatBudgetState,
} from "@/lib/budgetVersion";
import type { BudgetVersionEntry, BudgetVersionItem, UserSettings } from "@/types/settings";

const AMOUNT_EPSILON = 0.000_001;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** État d'un axe du budget : son historique, ses valeurs plates et son mois. */
export interface BudgetAxisState {
  category: BudgetCategory;
  history: BudgetVersionEntry[];
  flat: FlatBudgetState;
  /** Jour courant (`YYYY-MM-DD`). */
  today: string;
  /** Mois budgétaire de CE budget (jour de paie). */
  config?: CustomMonthConfig;
}

/** Un montant resté constant pendant un ou plusieurs mois. */
export interface BudgetStep {
  /** Premier mois du palier, ou `null` quand il vaut depuis le début. */
  startMonth: string | null;
  /** Premier jour du palier, ou `null` quand il vaut depuis le début. */
  startDate: string | null;
  /** `null` : le poste n'existait pas encore (ou plus) pendant ce palier. */
  amount: number | null;
}

/** Ce que l'utilisateur demande. */
export type BudgetStepChange =
  /** « Le montant change » dès un mois ; les changements suivants restent. */
  | { kind: "fromMonth"; month: string; amount: number }
  /** « Depuis le début » : remplace le montant de départ jusqu'au changement suivant. */
  | { kind: "fromBeginning"; amount: number }
  /** « Je corrige une erreur » : remplace le montant de la période en cours. */
  | { kind: "correctCurrent"; amount: number }
  /** Corrige une période de l'historique, et éventuellement son mois de début. */
  | { kind: "editPeriod"; startMonth: string | null; amount: number; newStartMonth?: string }
  /** Supprime un changement : la période reprend le montant précédent. */
  | { kind: "removePeriod"; startMonth: string };

export interface BudgetStepMutation {
  history: BudgetVersionEntry[];
  flatAmount: number;
  flatDetailedEnabled?: boolean;
  flatItems?: BudgetVersionItem[];
  /** Rien n'a changé : ne rien écrire. */
  isNoOp: boolean;
}

// ---------------------------------------------------------------------------
// Lecture
// ---------------------------------------------------------------------------

function configOf(state: BudgetAxisState): CustomMonthConfig {
  return state.config ?? DEFAULT_CUSTOM_MONTH_CONFIG;
}

function contentOf(version: BudgetVersionEntry): DesiredContent {
  return {
    amount: version.amount,
    total: version.total,
    detailedEnabled: version.detailedEnabled,
    items: version.items,
  };
}

/**
 * Historique trié et sans trou. Un document sans historique (ancien format)
 * devient une seule version portant ses valeurs plates. Un trou est comblé par
 * la version qui le précède : la règle de lecture de `resolveVersionAmountOnDay`.
 */
function continuousTimeline(state: BudgetAxisState): BudgetVersionEntry[] {
  const { category, flat, history } = state;
  if (history.length === 0) {
    return [
      makeVersion(flat.earliestKnownDate ?? SENTINEL_START_DATE, flatContent(category, flat)),
    ];
  }
  const sorted = [...history].sort((a, b) => a.startDate.localeCompare(b.startDate));
  const unique = sorted.filter((v, i) => v.startDate !== sorted[i + 1]?.startDate);
  return unique.map((version, index) => ({
    ...version,
    endDate: index + 1 < unique.length ? dayBefore(unique[index + 1].startDate) : null,
  }));
}

/**
 * Montant porté par une version : `null` si le poste en est absent,
 * `undefined` si la version n'est pas détaillée (elle ne dit rien du poste).
 */
function valueOf(version: BudgetVersionEntry, itemId?: string): number | null | undefined {
  if (itemId === undefined) return versionAmount(version);
  if (version.detailedEnabled !== true) return undefined;
  return version.items?.find((item) => item.id === itemId)?.amount ?? null;
}

function sameValue(a: number | null, b: number | null): boolean {
  if (a === null || b === null) return a === b;
  return Math.abs(a - b) < AMOUNT_EPSILON;
}

function stepsOf(
  timeline: BudgetVersionEntry[],
  config: CustomMonthConfig,
  itemId?: string,
): BudgetStep[] {
  const raw: BudgetStep[] = [];
  timeline.forEach((version, index) => {
    const value = valueOf(version, itemId);
    if (index === 0) {
      raw.push({ startMonth: null, startDate: null, amount: value ?? null });
      return;
    }
    if (value === undefined) return;
    const step: BudgetStep = {
      startMonth: budgetMonthKeyForDate(version.startDate, config),
      startDate: version.startDate,
      amount: value,
    };
    // Un mois vaut ce qui s'applique à son dernier jour : deux versions du
    // même mois ne font qu'un palier, celui de la dernière.
    if (raw[raw.length - 1].startMonth === step.startMonth) raw.pop();
    raw.push(step);
  });

  return raw.filter((step, i) => i === 0 || !sameValue(step.amount, raw[i - 1].amount));
}

/**
 * Paliers d'un axe (ou d'un de ses postes), du plus ancien au plus récent.
 * Pour un poste ajouté en cours de route, la liste commence à son ajout.
 */
export function budgetSteps(state: BudgetAxisState, itemId?: string): BudgetStep[] {
  const steps = stepsOf(continuousTimeline(state), configOf(state), itemId);
  return steps[0].amount === null ? steps.slice(1) : steps;
}

/** Position du palier en vigueur pendant `month`, ou -1 s'il n'y en a pas. */
export function stepIndexForMonth(steps: BudgetStep[], month: string): number {
  let found = -1;
  steps.forEach((step, index) => {
    if (step.startMonth === null || step.startMonth <= month) found = index;
  });
  return found;
}

/** Montant en vigueur pendant `month` (`null` : le poste n'existe pas ce mois-là). */
export function stepAmountForMonth(steps: BudgetStep[], month: string): number | null {
  return steps[stepIndexForMonth(steps, month)]?.amount ?? null;
}

/** Mois budgétaire contenant aujourd'hui. */
export function currentBudgetMonth(state: BudgetAxisState): string {
  return budgetMonthKeyForDate(state.today, configOf(state));
}

/** Dernier mois d'un palier, ou `null` s'il n'a pas de fin. */
export function stepEndMonth(steps: BudgetStep[], index: number): string | null {
  const next = steps[index + 1];
  return next?.startMonth ? addMonthsToKey(next.startMonth, -1) : null;
}

/** Mois de début autorisés pour une période : entre ses deux voisines. */
export function periodStartBounds(
  steps: BudgetStep[],
  index: number,
): { min: string | null; max: string | null } {
  const previous = steps[index - 1];
  const next = steps[index + 1];
  return {
    min: previous?.startMonth ? addMonthsToKey(previous.startMonth, 1) : null,
    max: next?.startMonth ? addMonthsToKey(next.startMonth, -1) : null,
  };
}

/** Postes de la version en vigueur aujourd'hui (vide si l'axe n'est pas détaillé). */
export function activeItems(state: BudgetAxisState): BudgetVersionItem[] {
  const active = activeVersion(continuousTimeline(state), state.today);
  return active.detailedEnabled === true ? active.items ?? [] : [];
}

function activeVersion(timeline: BudgetVersionEntry[], today: string): BudgetVersionEntry {
  return resolveVersion(timeline, today) ?? timeline[0];
}

// ---------------------------------------------------------------------------
// Écriture
// ---------------------------------------------------------------------------

/** Coupe la version qui couvre `day` pour qu'une version commence ce jour-là. */
function splitAt(timeline: BudgetVersionEntry[], day: string): BudgetVersionEntry[] {
  const first = timeline[0];
  if (day <= first.startDate) {
    // La première version vaut aussi pour tout ce qui la précède : on garde
    // son contenu juste avant `day`, sinon le passé prendrait le nouveau montant.
    const before = dayBefore(day);
    return [
      { ...first, startDate: before, endDate: before },
      { ...first, id: freshId(), startDate: day },
      ...timeline.slice(1),
    ];
  }
  return timeline.flatMap((version) => {
    const covers = version.startDate < day && (version.endDate === null || version.endDate >= day);
    if (!covers) return [version];
    return [
      { ...version, endDate: dayBefore(day) },
      { ...version, id: freshId(), startDate: day },
    ];
  });
}

/** Applique `edit` au contenu de toutes les versions comprises dans [from, until[. */
function paint(
  timeline: BudgetVersionEntry[],
  from: string | null,
  until: string | null,
  edit: (content: DesiredContent) => DesiredContent,
): BudgetVersionEntry[] {
  let result = timeline;
  if (from !== null) result = splitAt(result, from);
  if (until !== null) result = splitAt(result, until);
  const now = new Date().toISOString();
  return result.map((version) => {
    if (from !== null && version.startDate < from) return version;
    if (until !== null && version.startDate >= until) return version;
    const content = edit(contentOf(version));
    if (contentEquals(version, content)) return version;
    const { id, startDate, endDate } = version;
    return { ...makeVersion(startDate, content), id, endDate, updatedAt: now };
  });
}

function withAmount(category: BudgetCategory, amount: number) {
  return (content: DesiredContent): DesiredContent => {
    const current = content.amount ?? content.total ?? 0;
    if (Math.abs(current - amount) < AMOUNT_EPSILON) return content;
    if (category === "income") return { amount };
    // Un montant global remplace le détail ; les lignes restent stockées.
    return { total: amount, detailedEnabled: false, items: content.items ?? [] };
  };
}

function withItems(content: DesiredContent, items: BudgetVersionItem[]): DesiredContent {
  return {
    total: items.reduce((sum, item) => sum + item.amount, 0),
    detailedEnabled: items.length > 0,
    items,
  };
}

function withItemAmount(item: BudgetVersionItem, amount: number | null) {
  return (content: DesiredContent): DesiredContent => {
    // Période non détaillée : son total fait foi, le poste n'y existe pas.
    if (content.detailedEnabled !== true) return content;
    const items = content.items ?? [];
    const existing = items.find((entry) => entry.id === item.id);
    if (amount === null) {
      return existing ? withItems(content, items.filter((entry) => entry.id !== item.id)) : content;
    }
    if (existing) {
      if (Math.abs(existing.amount - amount) < AMOUNT_EPSILON) return content;
      return withItems(
        content,
        items.map((entry) => (entry.id === item.id ? { ...entry, amount } : entry)),
      );
    }
    return withItems(content, [...items, { ...item, amount }]);
  };
}

/** Un poste connu de l'historique, même s'il a disparu de la version du jour. */
function findItem(timeline: BudgetVersionEntry[], itemId: string): BudgetVersionItem | null {
  for (let i = timeline.length - 1; i >= 0; i -= 1) {
    const item = timeline[i].items?.find((entry) => entry.id === itemId);
    if (item) return item;
  }
  return null;
}

function finish(
  state: BudgetAxisState,
  before: BudgetVersionEntry[],
  painted: BudgetVersionEntry[],
): BudgetStepMutation {
  const { category, flat, history, today } = state;
  const after = capped(coalesce(painted));
  const reference = coalesce(before);
  const unchanged =
    after.length === reference.length &&
    after.every(
      (version, index) =>
        // Le premier début n'est qu'une ancre : il vaut « depuis toujours ».
        (index === 0 || version.startDate === reference[index].startDate) &&
        contentEquals(version, contentOf(reference[index])),
    );

  if (unchanged) {
    return {
      history,
      flatAmount: flatAmount(category, flat),
      flatDetailedEnabled: flatDetailedEnabled(category, flat),
      flatItems: flatItems(category, flat),
      isNoOp: true,
    };
  }

  // Les valeurs plates suivent la version en vigueur aujourd'hui : c'est ce
  // que lisent les anciens clients, le widget et la montre.
  const active = activeVersion(after, today);
  return {
    // Un document sans historique qui garde un seul montant reste sans historique.
    history: history.length === 0 && after.length === 1 ? [] : after,
    flatAmount: versionAmount(active),
    flatDetailedEnabled: category === "income" ? undefined : active.detailedEnabled ?? false,
    flatItems: category === "income" ? undefined : active.items ?? [],
    isNoOp: false,
  };
}

/**
 * Applique la demande de l'utilisateur à un axe, ou à un seul de ses postes
 * quand `itemId` est fourni. Fonction pure : elle sert aussi à l'aperçu.
 */
export function applyBudgetStepChange(
  state: BudgetAxisState,
  change: BudgetStepChange,
  itemId?: string,
): BudgetStepMutation {
  const config = configOf(state);
  const timeline = continuousTimeline(state);
  const noOp = () => finish(state, timeline, timeline);

  if ("amount" in change && (!Number.isFinite(change.amount) || change.amount < 0)) return noOp();
  const item = itemId === undefined ? null : findItem(timeline, itemId);
  if (itemId !== undefined && !item) return noOp();

  const amountEdit = (amount: number | null) =>
    item ? withItemAmount(item, amount) : withAmount(state.category, amount ?? 0);

  /** Reprend, entre deux jours, ce qui valait le jour `source`. */
  const paintFrom = (
    list: BudgetVersionEntry[],
    from: string,
    until: string | null,
    source: string,
    amount: number | null,
  ) => {
    if (item) return paint(list, from, until, amountEdit(amount));
    const content = contentOf(activeVersion(list, source));
    return paint(list, from, until, () => content);
  };

  const all = stepsOf(timeline, config, itemId);
  const steps = all[0].amount === null ? all.slice(1) : all;
  const startOf = (step: BudgetStep | undefined) => step?.startDate ?? null;

  switch (change.kind) {
    case "fromMonth": {
      const next = all.find((step) => step.startMonth !== null && step.startMonth > change.month);
      return finish(
        state,
        timeline,
        paint(timeline, periodStartKey(change.month, config), startOf(next), amountEdit(change.amount)),
      );
    }

    case "fromBeginning":
      return finish(
        state,
        timeline,
        paint(timeline, null, startOf(steps[1]), amountEdit(change.amount)),
      );

    case "correctCurrent": {
      const index = Math.max(
        stepIndexForMonth(steps, budgetMonthKeyForDate(state.today, config)),
        0,
      );
      if (!steps[index]) return noOp();
      return finish(
        state,
        timeline,
        paint(timeline, startOf(steps[index]), startOf(steps[index + 1]), amountEdit(change.amount)),
      );
    }

    case "editPeriod": {
      const index = all.findIndex((step) => step.startMonth === change.startMonth);
      const step = all[index];
      if (!step || (index === 0 && step.amount === null)) return noOp();
      const until = startOf(all[index + 1]);
      let list = timeline;
      let from = startOf(step);

      const target = change.newStartMonth;
      if (target !== undefined && target !== step.startMonth && from !== null) {
        const { min, max } = periodStartBounds(all, index);
        if ((min !== null && target < min) || (max !== null && target > max)) return noOp();
        const moved = periodStartKey(target, config);
        list =
          moved < from
            ? paintFrom(list, moved, from, from, step.amount)
            : paintFrom(list, from, moved, dayBefore(from), all[index - 1].amount);
        from = moved;
      }
      return finish(state, timeline, paint(list, from, until, amountEdit(change.amount)));
    }

    case "removePeriod": {
      const index = all.findIndex((step) => step.startMonth === change.startMonth);
      const from = startOf(all[index]);
      const previous = all[index - 1];
      // Retirer l'ajout d'un poste serait le supprimer : ce n'est pas un changement.
      if (from === null || !previous || (index === 1 && previous.amount === null)) return noOp();
      return finish(
        state,
        timeline,
        paintFrom(timeline, from, startOf(all[index + 1]), dayBefore(from), previous.amount),
      );
    }
  }
}

/**
 * Enregistre la liste des postes éditée par l'utilisateur : ajouts et
 * suppressions valent dès le mois en cours et se propagent aux changements
 * programmés ; un nom ou un ordre vaut partout. Les montants des postes
 * existants ne sont jamais touchés ici.
 */
export function applyBudgetItemList(
  state: BudgetAxisState,
  items: BudgetVersionItem[],
): BudgetStepMutation {
  const timeline = continuousTimeline(state);
  if (state.category === "income") return finish(state, timeline, timeline);

  const known = new Set(activeItems(state).map((item) => item.id));
  const wanted = new Map(items.map((item, order) => [item.id, { ...item, order }]));
  const added = items.filter((item) => !known.has(item.id));
  const removed = new Set([...known].filter((id) => !wanted.has(id)));
  const from = periodStartKey(currentBudgetMonth(state), configOf(state));

  const renamed = paint(timeline, null, null, (content) => {
    if (!content.items) return content;
    const next = content.items
      .map((item, index) => ({
        ...item,
        name: wanted.get(item.id)?.name ?? item.name,
        order: wanted.get(item.id)?.order ?? item.order ?? index,
      }))
      .sort((a, b) => a.order - b.order);
    return itemsEqual(next, content.items) ? content : { ...content, items: next };
  });

  if (added.length === 0 && removed.size === 0) return finish(state, timeline, renamed);

  return finish(
    state,
    timeline,
    paint(renamed, from, null, (content) => {
      if (content.detailedEnabled !== true) return content;
      const kept = (content.items ?? []).filter((item) => !removed.has(item.id));
      const missing = added.filter((item) => !kept.some((entry) => entry.id === item.id));
      return withItems(
        content,
        [...kept, ...missing.map((item) => wanted.get(item.id) as BudgetVersionItem)].map(
          ({ id, name, amount, order }) => ({ id, name, amount, order }),
        ),
      );
    }),
  );
}

/** Champs Firestore à écrire pour une modification (format inchangé). */
export function settingsPatchFromStepMutation(
  mutation: BudgetStepMutation,
  category: BudgetCategory,
): Partial<UserSettings> {
  const patch = {
    [historyFieldFor(category)]: mutation.history,
    [amountFieldFor(category)]: mutation.flatAmount,
  } as Partial<UserSettings>;
  if (category === "fixedCosts") {
    patch.fixedCostsDetailedEnabled = mutation.flatDetailedEnabled ?? false;
    patch.fixedCostsItems = mutation.flatItems ?? [];
  } else if (category === "savings") {
    patch.savingsDetailedEnabled = mutation.flatDetailedEnabled ?? false;
    patch.savingsItems = mutation.flatItems ?? [];
  }
  return patch;
}

/** Les mêmes champs, tels qu'ils sont dans `settings` : sert à « Annuler ». */
export function settingsSnapshot(
  settings: UserSettings,
  category: BudgetCategory,
): Partial<UserSettings> {
  const history = settings[historyFieldFor(category)] ?? [];
  if (category === "income") return { incomeHistory: history, monthlyIncome: settings.monthlyIncome };
  if (category === "fixedCosts") {
    return {
      fixedCostsHistory: history,
      fixedCosts: settings.fixedCosts,
      fixedCostsDetailedEnabled: settings.fixedCostsDetailedEnabled,
      fixedCostsItems: settings.fixedCostsItems,
    };
  }
  return {
    savingsHistory: history,
    monthlySavings: settings.monthlySavings,
    savingsDetailedEnabled: settings.savingsDetailedEnabled,
    savingsItems: settings.savingsItems,
  };
}

/**
 * Réglages dont les valeurs plates suivent la version en vigueur aujourd'hui.
 * Un changement programmé prend effet sans écriture : à l'affichage, les
 * valeurs plates peuvent donc encore porter l'ancien montant.
 */
export function settingsWithActiveAmounts(settings: UserSettings, today: string): UserSettings {
  const income = resolveVersion(settings.incomeHistory, today);
  const fixedCosts = resolveVersion(settings.fixedCostsHistory, today);
  const savings = resolveVersion(settings.savingsHistory, today);
  return {
    ...settings,
    ...(income ? { monthlyIncome: versionAmount(income) } : {}),
    ...(fixedCosts
      ? {
          fixedCosts: versionAmount(fixedCosts),
          fixedCostsDetailedEnabled: fixedCosts.detailedEnabled === true,
          fixedCostsItems: fixedCosts.items ?? settings.fixedCostsItems,
        }
      : {}),
    ...(savings
      ? {
          monthlySavings: versionAmount(savings),
          savingsDetailedEnabled: savings.detailedEnabled === true,
          savingsItems: savings.items ?? settings.savingsItems,
        }
      : {}),
  };
}
