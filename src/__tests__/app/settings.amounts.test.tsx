/**
 * Parcours complet des Réglages : du bouton jusqu'au document Firestore écrit.
 * Seul Firestore est simulé, par un document en mémoire.
 */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import SettingsPage from "@/app/(protected)/settings/page";

let stored: Record<string, unknown> = {};
const refs: string[] = [];
let budgetId = "default";

jest.mock("next/navigation", () => ({ useRouter: () => ({ back: jest.fn() }) }));
const user = { uid: "user-1", displayName: "Test", email: "test@example.com", photoURL: null };
jest.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user }) }));
jest.mock("@/context/AnonymousModeContext", () => ({
  useAnonymousMode: () => ({ anonymousMode: false, anonymousModeReady: true, setAnonymousMode: jest.fn() }),
}));
jest.mock("@/context/BudgetContext", () => ({
  useBudget: () => ({ budgets: [{ id: "budget-2", name: "Compte joint" }], currentBudgetId: budgetId }),
}));
jest.mock("@/lib/firebase", () => ({ db: {}, auth: {} }));
jest.mock("firebase/firestore", () => ({
  collection: jest.fn(),
  doc: (_db: unknown, ...path: string[]) => path.join("/"),
  getDoc: async (ref: string) =>
    ref.endsWith("settings/general")
      ? { exists: () => true, data: () => JSON.parse(JSON.stringify(stored)) }
      : { exists: () => false, data: () => undefined },
  getDocs: async () => ({ forEach: () => undefined }),
  setDoc: async (ref: string, data: Record<string, unknown>) => {
    refs.push(ref);
    stored = JSON.parse(JSON.stringify(data));
  },
  updateDoc: jest.fn(),
  writeBatch: jest.fn(),
  increment: jest.fn(),
}));
jest.mock("@/hooks/useNotifications", () => ({
  useNotifications: () => ({ permission: "default", requestPermission: jest.fn(), disableNotifications: jest.fn(), loading: false }),
}));
jest.mock("@/components/ThemeToggle", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/settings/BudgetManager", () => ({ __esModule: true, default: () => null }));

const version = (id: string, startDate: string, endDate: string | null, amount: number) => ({
  id, startDate, endDate, amount, updatedAt: "2026-01-01T00:00:00.000Z",
});
const legacy = {
  monthlyIncome: 2450, isFixedIncome: true, fixedCosts: 840, monthlySavings: 250, bentoPreset: "balanced",
  anonymousMode: false, currency: "EUR", isOnboarded: true, fixedCostsItems: [], savingsItems: [],
  fixedCostsDetailedEnabled: false, savingsDetailedEnabled: false,
};
const withHistory = {
  ...legacy,
  incomeHistory: [version("a", "0001-01-01", "2026-03-31", 2300), version("b", "2026-04-01", null, 2450)],
};
const history = () =>
  ((stored.incomeHistory ?? []) as { startDate: string; amount: number }[]).map((v) => [v.startDate, v.amount]);

const open = async (name: RegExp) => {
  render(<SettingsPage />);
  await userEvent.click(await screen.findByRole("button", { name }));
  return within(await screen.findByRole("dialog"));
};
const type = async (dialog: ReturnType<typeof within>, value: string) => {
  const input = dialog.getByLabelText("Nouveau montant par mois");
  await userEvent.clear(input);
  await userEvent.type(input, value);
};

beforeEach(() => {
  jest.useFakeTimers({ now: new Date("2027-01-01T10:00:00"), doNotFake: ["setTimeout", "setInterval", "queueMicrotask", "nextTick", "setImmediate"] });
  refs.length = 0;
  budgetId = "default";
  stored = { ...withHistory };
});
afterEach(() => jest.useRealTimers());

it("n'écrit rien pendant la saisie, puis enregistre dès ce mois-ci", async () => {
  const dialog = await open(/^Salaire/);
  expect(dialog.getByRole("button", { name: "Appliquer dès janvier 2027" })).toBeDisabled();
  await type(dialog, "2600,50");
  expect(dialog.getByText(/^Jusqu’à décembre 2026/)).toBeInTheDocument();
  expect(refs).toHaveLength(0);

  await userEvent.click(dialog.getByRole("button", { name: "Appliquer dès janvier 2027" }));
  await waitFor(() => expect(refs).toEqual(["users/user-1/settings/general"]));
  expect(history()).toEqual([["0001-01-01", 2300], ["2026-04-01", 2450], ["2027-01-01", 2600.5]]);
  expect(stored.monthlyIncome).toBe(2600.5);
  expect(stored.fixedCosts).toBe(840);
});

it("« Annuler » rétablit exactement le document", async () => {
  const dialog = await open(/^Salaire/);
  await type(dialog, "2600");
  await userEvent.click(dialog.getByRole("button", { name: /^Appliquer dès/ }));
  await userEvent.click(await screen.findByRole("button", { name: "Annuler" }));
  await waitFor(() => expect(stored).toEqual(withHistory));
});

it("« Annuler » n'efface pas un changement fait entre-temps sur un autre appareil", async () => {
  const dialog = await open(/^Salaire/);
  await type(dialog, "2600");
  await userEvent.click(dialog.getByRole("button", { name: /^Appliquer dès/ }));
  const undo = await screen.findByRole("button", { name: "Annuler" });
  stored = { ...stored, monthlyIncome: 3000, incomeHistory: [version("ios", "0001-01-01", null, 3000)] };
  await userEvent.click(undo);
  expect(await screen.findByText(/modifié depuis/)).toBeInTheDocument();
  expect(history()).toEqual([["0001-01-01", 3000]]);
});

it("« Depuis le début » remplace le montant de départ et garde la suite", async () => {
  const dialog = await open(/^Salaire/);
  await userEvent.click(dialog.getByRole("radio", { name: "Depuis le début" }));
  expect(dialog.getByLabelText("Nouveau montant par mois")).toHaveValue("2300");
  await type(dialog, "2250");
  await userEvent.click(dialog.getByRole("button", { name: "Appliquer du début à mars 2026" }));
  await waitFor(() => expect(history()).toEqual([["0001-01-01", 2250], ["2026-04-01", 2450]]));
});

it("« Autre mois » programme un changement sans toucher au montant d'aujourd'hui", async () => {
  const dialog = await open(/^Salaire/);
  await userEvent.click(dialog.getByRole("radio", { name: "Autre mois" }));
  await userEvent.click(dialog.getByRole("button", { name: "Mois suivant" }));
  await type(dialog, "2600");
  await userEvent.click(dialog.getByRole("button", { name: "Appliquer dès mars 2027" }));
  await waitFor(() => expect(history().slice(-1)).toEqual([["2027-03-01", 2600]]));
  expect(stored.monthlyIncome).toBe(2450);
  expect(await screen.findByText("Change en mars 2027")).toBeInTheDocument();
});

it("corrige puis supprime une période depuis l'historique", async () => {
  const dialog = await open(/^Salaire/);
  await userEvent.click(dialog.getByRole("button", { name: /Corriger la période avr. 2026/ }));
  await userEvent.click(dialog.getByRole("button", { name: "Mois précédent" }));
  await userEvent.click(dialog.getByRole("button", { name: "Enregistrer la correction" }));
  await waitFor(() => expect(history()).toEqual([["0001-01-01", 2300], ["2026-03-01", 2450]]));

  await userEvent.click(await dialog.findByRole("button", { name: /Corriger la période mars 2026/ }));
  await userEvent.click(dialog.getByRole("button", { name: /^Supprimer ce changement/ }));
  await waitFor(() => expect(history()).toEqual([["0001-01-01", 2300]]));
  expect(stored.monthlyIncome).toBe(2300);
});

it("écrit dans le budget affiché, et nomme ce budget", async () => {
  budgetId = "budget-2";
  stored = { ...legacy };
  const dialog = await open(/^Épargne/);
  expect(dialog.getByText("Compte joint")).toBeInTheDocument();
  await userEvent.click(dialog.getByRole("radio", { name: /Je corrige une erreur/ }));
  await type(dialog, "300");
  await userEvent.click(dialog.getByRole("button", { name: "Corriger depuis le début" }));
  await waitFor(() => expect(refs).toEqual(["users/user-1/budgets/budget-2/settings/general"]));
  expect(stored.monthlySavings).toBe(300);
});

it("change un poste détaillé sans toucher aux autres", async () => {
  const items = [{ id: "loyer", name: "Loyer", amount: 780 }, { id: "box", name: "Internet", amount: 30 }];
  stored = { ...legacy, fixedCosts: 810, fixedCostsItems: items, fixedCostsDetailedEnabled: true };
  const dialog = await open(/Changer le montant de Internet/);
  await type(dialog, "35");
  await userEvent.click(dialog.getByRole("button", { name: /^Appliquer dès/ }));
  await waitFor(() => expect(stored.fixedCosts).toBe(815));
  expect(stored.fixedCostsItems).toMatchObject([{ id: "loyer", amount: 780 }, { id: "box", amount: 35 }]);

  await userEvent.click(dialog.getByRole("button", { name: "Total" }));
  expect(dialog.getByText("Derniers changements")).toBeInTheDocument();
  expect(dialog.queryByLabelText("Nouveau montant par mois")).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("renomme et ajoute un poste sans perdre de frappe", async () => {
  stored = { ...legacy, fixedCosts: 780, fixedCostsItems: [{ id: "loyer", name: "Loyer", amount: 780 }], fixedCostsDetailedEnabled: true };
  render(<SettingsPage />);
  await userEvent.type(await screen.findByLabelText("Nom de la ligne 1"), " Paris");
  await userEvent.click(screen.getByRole("button", { name: /Ajouter une ligne à Charges/ }));
  await waitFor(() => expect(stored.fixedCostsItems).toMatchObject([{ name: "Loyer Paris", amount: 780 }, { amount: 0 }]));
  expect(stored.fixedCosts).toBe(780);
});
