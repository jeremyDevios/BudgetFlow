import React from "react";
import { act, render, screen } from "@testing-library/react";

import SyncStatusBanner from "@/components/SyncStatusBanner";
import { _resetSyncHealth, reportSyncIssue } from "@/lib/syncHealth";

jest.mock("@/lib/firebase", () => ({
  auth: { currentUser: { uid: "u1", getIdToken: async () => "token" } },
}));
jest.mock("firebase/auth", () => ({ signOut: jest.fn() }));
jest.mock("@/context/BudgetContext", () => ({
  useBudget: () => ({ budgets: [{ id: "budget-1", name: "Maison" }] }),
}));

const denied = Object.assign(new Error("denied"), { code: "permission-denied" });

beforeEach(() => {
  localStorage.clear();
  _resetSyncHealth();
  global.fetch = jest.fn(async () => ({ ok: false })) as unknown as typeof fetch;
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it("reste invisible quand tout va bien", () => {
  render(<SyncStatusBanner />);
  expect(screen.queryByRole("status")).toBeNull();
});

it("nomme le budget secondaire en échec et rassure sur le reste", async () => {
  render(<SyncStatusBanner />);
  await act(() => reportSyncIssue("Lecture", denied, { budgetId: "budget-1" }));
  expect(screen.getByText("Budget non synchronisé : Maison")).toBeTruthy();
  expect(screen.getByText(/Le reste de votre compte fonctionne/)).toBeTruthy();
});

it("propose de se reconnecter quand la session a expiré", async () => {
  render(<SyncStatusBanner />);
  await act(() => reportSyncIssue("Lecture", { code: "auth/user-token-expired" }));
  expect(screen.getByRole("button", { name: "Se reconnecter" })).toBeTruthy();
});

it("apparaît à la coupure réseau et disparaît au retour", () => {
  render(<SyncStatusBanner />);
  act(() => { window.dispatchEvent(new Event("offline")); });
  expect(screen.getByText("Hors ligne")).toBeTruthy();
  act(() => { window.dispatchEvent(new Event("online")); });
  expect(screen.queryByRole("status")).toBeNull();
});
