/**
 * Santé de la synchronisation côté web.
 *
 * Point d'entrée unique des erreurs Firebase : `reportSyncIssue` classe
 * l'erreur, met à jour l'état lu par `SyncStatusBanner` et signale l'anomalie
 * à l'administrateur (board feedback), sans jamais lever.
 */
import { auth } from "@/lib/firebase";
import { logger } from "@/lib/logger";

export type SyncIssueCategory =
  | "network"
  | "session"
  | "permission"
  | "quota"
  | "unknown";

export type SyncHealthStatus = "ok" | "offline" | "session" | "error";

export interface SyncHealth {
  status: SyncHealthStatus;
  /** Budgets concernés ("default" = principal) ; vide si indéterminé. */
  budgetIds: string[];
}

interface IssueOptions {
  budgetId?: string;
  /** Tâche de fond : signalée, sans alarmer l'utilisateur. */
  background?: boolean;
}

export const REPORT_TITLE_PREFIX = "Sync — ";
const REPORT_COOLDOWN_MS = 12 * 60 * 60 * 1000;
const REPORT_DATES_KEY = "sync_report_dates";
const DEVICE_KEY = "feedback_device_id";
const MAX_TRAIL = 30;

const SESSION_CODES = new Set([
  "unauthenticated",
  "auth/user-token-expired",
  "auth/invalid-user-token",
  "auth/user-disabled",
  "auth/user-not-found",
  "auth/requires-recent-login",
  "auth/invalid-credential",
]);
const NETWORK_CODES = new Set([
  "unavailable",
  "deadline-exceeded",
  "auth/network-request-failed",
]);

const HEALTHY: SyncHealth = { status: "ok", budgetIds: [] };
let health: SyncHealth = HEALTHY;
let trail: string[] = [];
const listeners = new Set<() => void>();

export function getSyncHealth(): SyncHealth {
  return health;
}

export function getServerSyncHealth(): SyncHealth {
  return HEALTHY;
}

export function subscribeSyncHealth(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setHealth(next: SyncHealth) {
  health = next;
  listeners.forEach((listener) => listener());
}

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === "string" ? code.replace(/^firestore\//, "") : "";
}

export function classifySyncError(error: unknown): SyncIssueCategory {
  const code = errorCode(error);
  if (SESSION_CODES.has(code)) return "session";
  if (NETWORK_CODES.has(code)) return "network";
  if (code === "permission-denied") return "permission";
  if (code === "resource-exhausted" || code === "auth/too-many-requests") return "quota";
  return "unknown";
}

function isOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

/**
 * « Permission refusée » : session morte ou règle Firestore ? Seul un
 * renouvellement forcé du jeton permet de trancher.
 */
async function isSessionDead(): Promise<boolean> {
  try {
    const user = auth.currentUser;
    if (!user) return true;
    if (typeof user.getIdToken !== "function") return false;
    await user.getIdToken(true);
    return false;
  } catch (error) {
    return classifySyncError(error) === "session";
  }
}

export function markOffline(): void {
  if (health.status !== "session") setHealth({ status: "offline", budgetIds: [] });
}

export function markOnline(): void {
  if (health.status === "offline") setHealth(HEALTHY);
}

export async function reportSyncIssue(
  context: string,
  error: unknown,
  options: IssueOptions = {},
): Promise<void> {
  logger.sanitizedError(context, error);
  const code = errorCode(error);
  trail = [...trail, `${new Date().toISOString()} ${context} (${code || "sans code"})`].slice(-MAX_TRAIL);

  let category = classifySyncError(error);
  if (category === "network" || isOffline()) {
    if (!options.background) markOffline();
    return; // Une coupure réseau n'est pas une anomalie.
  }
  if (category === "permission" && (await isSessionDead())) category = "session";

  if (category === "session") {
    setHealth({ status: "session", budgetIds: [] });
  } else if (!options.background && health.status !== "session") {
    const budgetIds = options.budgetId
      ? Array.from(new Set([...health.budgetIds, options.budgetId]))
      : health.budgetIds;
    setHealth({ status: "error", budgetIds });
  }

  await sendReport(context, error, category, options);
}

// ── Signalement à l'administrateur ───────────────────────────────────────────

function readReportDates(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(REPORT_DATES_KEY) ?? "{}");
  } catch {
    return {};
  }
}

function deviceId(): string {
  const existing = localStorage.getItem(DEVICE_KEY);
  if (existing) return existing;
  const created = crypto.randomUUID();
  localStorage.setItem(DEVICE_KEY, created);
  return created;
}

const inFlight = new Set<string>();

async function sendReport(
  context: string,
  error: unknown,
  category: SyncIssueCategory,
  options: IssueOptions,
): Promise<void> {
  if (typeof window === "undefined" || typeof fetch !== "function") return;
  const code = errorCode(error);
  const uid = auth.currentUser?.uid ?? "aucune session";
  const key = [context, code, uid, options.budgetId ?? ""].join("|");
  if (inFlight.has(key)) return;
  inFlight.add(key);

  try {
    const now = Date.now();
    const dates = Object.fromEntries(
      Object.entries(readReportDates()).filter(([, date]) => now - date < REPORT_COOLDOWN_MS),
    );
    if (dates[key]) return;

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "X-Device-Id": deviceId(),
    };
    const boardsResponse = await fetch("/api/feedback/boards", { headers });
    if (!boardsResponse.ok) return;
    const boards: { id: string; name: string }[] = (await boardsResponse.json()).data ?? [];
    const board =
      boards.find(({ name }) => /bug|erreur|error|incident|anomalie|sync/i.test(name)) ?? boards[0];
    if (!board) return;

    const message = error instanceof Error ? error.message : String(error ?? "n/a");
    const content = [
      `Contexte : ${context}`,
      `Catégorie : ${category}`,
      `Erreur : ${message.slice(0, 600)} (code ${code || "n/a"})`,
      `Date : ${new Date(now).toISOString()}`,
      `Utilisateur : ${uid}`,
      `Budget : ${options.budgetId ?? "n/a"}`,
      `Page : ${window.location.pathname}`,
      `Plateforme : web — ${navigator.userAgent}`,
      "",
      "Derniers événements :",
      ...[...trail].reverse().map((entry) => `- ${entry}`),
    ].join("\n").slice(0, 4500);
    const body = JSON.stringify({
      title: `${REPORT_TITLE_PREFIX}${context}`.slice(0, 180),
      content,
      boardId: board.id,
      kind: "diagnostic",
    });

    const token = category === "session"
      ? null
      : await auth.currentUser?.getIdToken().catch(() => null);
    const send = (authToken?: string | null) =>
      fetch("/api/feedback/posts", {
        method: "POST",
        headers: authToken ? { ...headers, Authorization: `Bearer ${authToken}` } : headers,
        body,
      });
    let response = await send(token);
    // Jeton refusé : c'est la panne à signaler, on renvoie sans session.
    if (response.status === 401 && token) response = await send(null);

    if (response.ok) {
      localStorage.setItem(REPORT_DATES_KEY, JSON.stringify({ ...dates, [key]: now }));
    }
  } catch (reportError) {
    logger.sanitizedError("Signalement d'anomalie non envoyé", reportError);
  } finally {
    inFlight.delete(key);
  }
}

/** Pour les tests. */
export function _resetSyncHealth(): void {
  trail = [];
  inFlight.clear();
  setHealth(HEALTHY);
}
