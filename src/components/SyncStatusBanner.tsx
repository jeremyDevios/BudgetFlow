"use client";

import { useEffect, useSyncExternalStore } from "react";
import { signOut } from "firebase/auth";
import { AlertTriangle, WifiOff } from "lucide-react";

import { useBudget } from "@/context/BudgetContext";
import { auth } from "@/lib/firebase";
import {
  getServerSyncHealth,
  getSyncHealth,
  markOffline,
  markOnline,
  reportSyncIssue,
  subscribeSyncHealth,
} from "@/lib/syncHealth";
import { DEFAULT_BUDGET_ID } from "@/types/budget";

/** Prévient l'utilisateur quand ses données ne sont pas synchronisées. */
export default function SyncStatusBanner() {
  const health = useSyncExternalStore(subscribeSyncHealth, getSyncHealth, getServerSyncHealth);
  const { budgets } = useBudget();

  useEffect(() => {
    if (!navigator.onLine) markOffline();
    window.addEventListener("offline", markOffline);
    window.addEventListener("online", markOnline);
    return () => {
      window.removeEventListener("offline", markOffline);
      window.removeEventListener("online", markOnline);
    };
  }, []);

  if (health.status === "ok") return null;

  const onlySecondary =
    health.budgetIds.length > 0 && !health.budgetIds.includes(DEFAULT_BUDGET_ID);
  const names = budgets
    .filter((budget) => health.budgetIds.includes(budget.id))
    .map((budget) => budget.name)
    .join(", ");

  const content = {
    offline: {
      title: "Hors ligne",
      message: "Vos modifications seront envoyées au retour de la connexion. Gardez cet onglet ouvert.",
      action: null,
    },
    session: {
      title: "Votre session a expiré",
      message: "Vos données en ligne sont intactes. Reconnectez-vous pour continuer.",
      action: "Se reconnecter",
    },
    error: {
      title: onlySecondary
        ? `Budget non synchronisé${names ? ` : ${names}` : ""}`
        : "Une opération n'a pas abouti",
      message: onlySecondary
        ? "Le reste de votre compte fonctionne normalement. Le problème nous a été signalé."
        : "Certaines données affichées peuvent être incomplètes. Le problème nous a été signalé.",
      action: "Réessayer",
    },
  }[health.status];

  const handleAction = async () => {
    if (health.status !== "session") {
      window.location.reload();
      return;
    }
    try {
      await signOut(auth);
    } catch (error) {
      void reportSyncIssue("Déconnexion avant reconnexion", error, { background: true });
    }
    window.location.assign("/login");
  };

  const Icon = health.status === "offline" ? WifiOff : AlertTriangle;

  return (
    <div
      role="status"
      className="sticky top-0 z-50 flex items-start gap-3 border-b border-app-border bg-app-surface px-4 py-3 text-app-text"
    >
      <Icon className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">{content.title}</p>
        <p className="text-xs opacity-80">{content.message}</p>
      </div>
      {content.action && (
        <button
          type="button"
          onClick={handleAction}
          className="shrink-0 rounded-lg border border-app-border px-3 py-1.5 text-xs font-semibold"
        >
          {content.action}
        </button>
      )}
    </div>
  );
}
