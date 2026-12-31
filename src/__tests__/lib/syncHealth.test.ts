import {
  _resetSyncHealth, classifySyncError, getSyncHealth, markOffline, markOnline, reportSyncIssue,
} from "@/lib/syncHealth";

const getIdToken = jest.fn();
const mockAuth: { currentUser: unknown } = { currentUser: null };
jest.mock("@/lib/firebase", () => ({ get auth() { return mockAuth; } }));

const fetchMock = jest.fn();
const denied = Object.assign(new Error("denied"), { code: "permission-denied" });
const posts = () => fetchMock.mock.calls.filter(([url]) => url === "/api/feedback/posts");

beforeEach(() => {
  localStorage.clear();
  _resetSyncHealth();
  getIdToken.mockReset().mockResolvedValue("token");
  mockAuth.currentUser = { uid: "u1", getIdToken };
  fetchMock.mockReset().mockImplementation(async (url: string) =>
    url.endsWith("boards")
      ? { ok: true, json: async () => ({ data: [{ id: "b1", name: "Bugs" }] }) }
      : { ok: true, status: 201 });
  global.fetch = fetchMock as unknown as typeof fetch;
  Object.defineProperty(global.crypto, "randomUUID", { value: () => "device", configurable: true });
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it("ne confond pas panne réseau et session expirée", () => {
  expect(classifySyncError({ code: "auth/network-request-failed" })).toBe("network");
  expect(classifySyncError({ code: "auth/user-token-expired" })).toBe("session");
  expect(classifySyncError({ code: "permission-denied" })).toBe("permission");
  expect(classifySyncError(new Error("x"))).toBe("unknown");
});

it("refus avec jeton valide : bannière d'erreur ciblée et signalement détaillé", async () => {
  await reportSyncIssue("Lecture", denied, { budgetId: "budget-2" });
  expect(getSyncHealth()).toEqual({ status: "error", budgetIds: ["budget-2"] });
  const body = JSON.parse(posts()[0][1].body);
  expect(body).toMatchObject({ title: "Sync — Lecture", boardId: "b1", kind: "diagnostic" });
  expect(body.content).toContain("budget-2");
  expect(body.content).toContain("u1");
});

it("refus avec jeton mort : demande une reconnexion et signale sans jeton", async () => {
  getIdToken.mockRejectedValue({ code: "auth/user-token-expired" });
  await reportSyncIssue("Lecture", denied);
  expect(getSyncHealth().status).toBe("session");
  expect(posts()[0][1].headers.Authorization).toBeUndefined();
});

it("ne signale la même anomalie qu'une fois, sauf si l'envoi a échoué", async () => {
  fetchMock.mockImplementationOnce(async () => ({ ok: false }));
  await reportSyncIssue("Lecture", denied);
  expect(posts()).toHaveLength(0);
  await reportSyncIssue("Lecture", denied);
  await reportSyncIssue("Lecture", denied);
  expect(posts()).toHaveLength(1);
});

it("hors ligne : informe sans signaler, puis se rétablit", async () => {
  await reportSyncIssue("Lecture", { code: "unavailable" });
  expect(getSyncHealth().status).toBe("offline");
  expect(fetchMock).not.toHaveBeenCalled();
  markOnline();
  expect(getSyncHealth().status).toBe("ok");
});

it("une tâche de fond est signalée sans alarmer", async () => {
  await reportSyncIssue("Activité", denied, { background: true });
  expect(getSyncHealth().status).toBe("ok");
  expect(posts()).toHaveLength(1);
});

it("la session expirée reste prioritaire sur le hors ligne", async () => {
  await reportSyncIssue("Lecture", { code: "unauthenticated" });
  markOffline();
  expect(getSyncHealth().status).toBe("session");
});
