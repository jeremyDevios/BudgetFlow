import { GET, POST } from "@/app/api/feedback/posts/route";
import { _resetStore } from "@/lib/rateLimiter";

jest.mock("next/server", () => ({
  NextResponse: {
    json: (data: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => data,
    }),
  },
}));
jest.mock("@/lib/firebaseAdmin", () => ({ adminAuth: { verifyIdToken: jest.fn() } }));

const post = (body: object) =>
  POST({
    url: "http://localhost/api/feedback/posts",
    headers: { get: (name: string) => (name.toLowerCase() === "x-device-id" ? "d1" : null) },
    json: async () => body,
  } as unknown as Request);

beforeEach(() => {
  _resetStore();
  jest.spyOn(console, "info").mockImplementation(() => {});
  jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it("les signalements automatiques ne consomment pas le quota des avis", async () => {
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ data: { id: "p" } }) })) as unknown as typeof fetch;
  // Ancienne app iOS : préfixe de titre seul ; nouvelle : champ kind.
  for (let i = 0; i < 5; i++) {
    expect((await post({ title: "Sync — x", content: "c", boardId: "b" })).status).toBe(201);
    expect((await post({ title: "x", content: "c", boardId: "b", kind: "diagnostic" })).status).toBe(201);
  }
  expect((await post({ title: "x", content: "c", boardId: "b", kind: "diagnostic" })).status).toBe(429);
  expect((await post({ title: "Mon avis", content: "c", boardId: "b" })).status).toBe(201);
});

it("masque les signalements techniques aux utilisateurs", async () => {
  global.fetch = jest.fn(async () => ({
    ok: true,
    json: async () => ({ data: [{ title: "Sync — refus" }, { title: "Une idée" }], meta: 1 }),
  })) as unknown as typeof fetch;
  const response = await GET({ url: "http://localhost/api/feedback/posts" } as Request);
  expect(await response.json()).toEqual({ data: [{ title: "Une idée" }], meta: 1 });
});
