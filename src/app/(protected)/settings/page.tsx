"use client";

import { useAuth } from "@/context/AuthContext";
import { useAnonymousMode } from "@/context/AnonymousModeContext";
import { useBudget } from "@/context/BudgetContext";
import { useCurrency } from "@/context/CurrencyContext";
import { SUPPORTED_CURRENCIES, CurrencyCode, getCurrencySymbol } from "@/types/currency";
import { db, auth } from "@/lib/firebase";
import {
  envelopeCountField,
  envelopeDocRef,
  envelopesCollectionRef,
} from "@/lib/budgetService";
import { signOut } from "firebase/auth";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  updateDoc,
  writeBatch,
  increment,
} from "firebase/firestore";
import {
  validateEnvelopeNameWithMessage,
  checkEnvelopeQuota,
} from "@/lib/validation";
import {
  loadSettingsForBudget,
  saveSettings,
  saveSettingsForBudget,
  saveBudgetItemList,
  saveBudgetOperationForBudget,
  saveBudgetStepChange,
  undoBudgetChange,
  resolveDetailedEnabled,
  computeDetailedTotal,
  createEmptyBudgetSubItem,
  type SavedBudgetChange,
} from "@/lib/settingsService";
import {
  flatBudgetStateFrom,
  timelineFor,
  todayDayString,
  type BudgetCategory,
  type BudgetTimelineOperation,
} from "@/lib/budgetVersion";
import {
  settingsWithActiveAmounts,
  type BudgetAxisState,
  type BudgetStepChange,
} from "@/lib/budgetSteps";
import { DEFAULT_BUDGET_LABEL } from "@/lib/budgetPresentation";
import { DEFAULT_BUDGET_ID } from "@/types/budget";
import BudgetAmountDialog from "@/components/settings/BudgetAmountDialog";
import BudgetAmountRow from "@/components/settings/BudgetAmountRow";
import {
  fetchLinkedTransactions,
  migrateTransactionsToExisting,
  createEnvelopeAndMigrate,
  deleteEnvelopeAndTransactions,
} from "@/lib/envelopeService";
import { type Transaction } from "@/types/transaction";
import BudgetManager from "@/components/settings/BudgetManager";
import { UserSettings, DEFAULT_USER_SETTINGS, BudgetSubItem } from "@/types/settings";
import {
  getCustomMonthConfig,
  budgetPeriod,
  budgetMonthKeyForDate,
  isCustomMonthActive,
} from "@/lib/budgetMonth";
import { formatMonthRangeLabel } from "@/lib/dateUtils";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  MoveLeft,
  Plus,
  Trash2,
  Edit2,
  AlertTriangle,
  Bell,
  Loader2,
  Check,
  GripVertical,
  Briefcase,
  Clock,
  Coffee,
} from "lucide-react";

const DONATION_URL = "https://ko-fi.com/vizualy";
import { useNotifications } from "@/hooks/useNotifications";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  DragEndEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { logger } from "@/lib/logger";
import { reportSyncIssue } from "@/lib/syncHealth";
import ThemeToggle from "@/components/ThemeToggle";
import BudgetDetailEditor from "@/components/settings/BudgetDetailEditor";
import { Envelope } from "@/types/envelope";
import TemporaryEnvelopeForm, {
  ICON_MAP,
  COLORS,
  EnvelopeFormValues,
} from "@/components/settings/TemporaryEnvelopeForm";
import DeleteEnvelopeModal from "@/components/settings/DeleteEnvelopeModal";

// ---------------------------------------------------------------------------
// Types  (imported from @/types/settings)
// ---------------------------------------------------------------------------
// BentoPreset, UserSettings, and DEFAULT_USER_SETTINGS are defined in
// src/types/settings.ts and imported above. The local type declarations
// and resolveBentoPreset helper that used to live here have been removed.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function getInitials(displayName: string | null, email: string | null): string {
  if (displayName) {
    const parts = displayName.trim().split(/\s+/).slice(0, 2);
    return parts.map((p) => p[0].toUpperCase()).join("");
  }
  if (email) return email[0].toUpperCase();
  return "?";
}

/**
 * Formats a YYYY-MM string into a short French label, e.g. "janv. 25".
 * Used inside the temporary envelope row to display active-month chips.
 */
function formatMonth(ym: string): string {
  const [y, m] = ym.split("-");
  const d = new Date(parseInt(y), parseInt(m) - 1, 1);
  return d.toLocaleDateString("fr-FR", { month: "short", year: "2-digit" });
}

const CATEGORY_TITLES: Record<BudgetCategory, string> = {
  income: "Salaire",
  fixedCosts: "Charges fixes",
  savings: "Épargne",
};

/** Maps a detailed-mode flag to the budget axis it belongs to. */
function detailedCategoryFor(
  field: "fixedCostsDetailedEnabled" | "savingsDetailedEnabled",
): BudgetCategory {
  return field === "fixedCostsDetailedEnabled" ? "fixedCosts" : "savings";
}

/** Maps a sub-items list field to the budget axis it belongs to. */
function itemsCategoryFor(field: "fixedCostsItems" | "savingsItems"): BudgetCategory {
  return field === "fixedCostsItems" ? "fixedCosts" : "savings";
}

// ---------------------------------------------------------------------------
// SortableEnvelopeRow — permanent envelopes with drag-and-drop
// ---------------------------------------------------------------------------

function SortableEnvelopeRow({
  env,
  openModal,
  handleDeleteEnvelope,
  symbol,
}: {
  env: Envelope;
  openModal: (env?: Envelope) => void;
  handleDeleteEnvelope: (id: string, name: string) => void;
  symbol: string;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: env.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 50 : "auto",
    opacity: isDragging ? 0.5 : 1,
    position: "relative" as const,
  };

  const Icon = ICON_MAP[env.icon] || ICON_MAP["ShoppingCart"];

  return (
    <div
      ref={setNodeRef}
      style={style}
      className="bg-app-surface border border-app-border rounded-xl p-4 flex items-center justify-between group mb-3"
    >
      <div className="flex items-center gap-4">
        {/* Drag handle */}
        <div
          {...attributes}
          {...listeners}
          className="cursor-grab active:cursor-grabbing text-app-text-secondary hover:text-app-text p-1 -ml-2 touch-none"
        >
          <GripVertical className="w-5 h-5" />
        </div>

        {/* Icon badge */}
        <div className={`p-2 rounded-lg ${env.color} text-app-text`}>
          <Icon className="h-5 w-5" />
        </div>

        <div>
          <h3 className="font-bold">{env.name}</h3>
          <p className="text-sm text-app-text-secondary">
            {Number(env.budget).toFixed(2)} {symbol} / mois
          </p>
        </div>
      </div>

      <div className="flex items-center gap-2 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
        <button
          onClick={() => openModal(env)}
          className="p-2 text-app-text-secondary hover:text-app-text hover:bg-app-surface rounded-lg"
        >
          <Edit2 className="h-4 w-4" />
        </button>
        <button
          onClick={() => handleDeleteEnvelope(env.id, env.name)}
          className="p-2 text-app-text-secondary hover:text-red-500 hover:bg-red-900/20 rounded-lg"
        >
          <Trash2 className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// TemporaryEnvelopeRow — read-only row for the temporary section (no DnD)
// ---------------------------------------------------------------------------

function TemporaryEnvelopeRow({
  env,
  openModal,
  handleDeleteEnvelope,
  symbol,
}: {
  env: Envelope;
  openModal: (env?: Envelope) => void;
  handleDeleteEnvelope: (id: string, name: string) => void;
  symbol: string;
}) {
  const Icon = ICON_MAP[env.icon] || ICON_MAP["ShoppingCart"];
  const months = env.activeMonths ?? [];
  const visibleMonths = months.slice(0, 4);
  const hiddenCount = months.length - visibleMonths.length;

  return (
    <div
      className="rounded-xl p-4 flex items-center justify-between group mb-3"
      style={{
        background: "var(--color-temporary-bg)",
        border: "1px solid var(--color-temporary)",
      }}
    >
      <div className="flex items-center gap-3 min-w-0">
        {/* Icon badge */}
        <div className={`p-2 rounded-lg shrink-0 ${env.color} text-app-text`}>
          <Icon className="h-5 w-5" />
        </div>

        <div className="min-w-0">
          {/* Name + badge */}
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="font-bold truncate">{env.name}</h3>
            <span
              className="inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full shrink-0"
              style={{
                color: "var(--color-temporary)",
                background: "rgba(244,148,26,0.15)",
                border: "1px solid var(--color-temporary)",
              }}
            >
              <Clock className="h-3 w-3" />
              Temporaire
            </span>
          </div>

          <p className="text-sm text-app-text-secondary">
            {Number(env.budget).toFixed(2)} {symbol} / mois
          </p>

          {/* Active-month chips */}
          {visibleMonths.length > 0 && (
            <div className="flex flex-wrap gap-1 mt-1.5">
              {visibleMonths.map((m) => (
                <span
                  key={m}
                  className="text-xs px-1.5 py-0.5 rounded-md"
                  style={{
                    background: "var(--color-temporary-bg)",
                    color: "var(--color-temporary)",
                    border: "1px solid var(--color-temporary)",
                  }}
                >
                  {formatMonth(m)}
                </span>
              ))}
              {hiddenCount > 0 && (
                <span className="text-xs text-app-text-secondary self-center">
                  +{hiddenCount}
                </span>
              )}
            </div>
          )}

          {months.length === 0 && (
            <p className="text-xs text-red-400 mt-1 flex items-center gap-1">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              Aucun mois actif
            </p>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity ml-2">
        <button
          onClick={() => openModal(env)}
          className="p-2 text-app-text-secondary hover:text-app-text hover:bg-app-surface rounded-lg"
        >
          <Edit2 className="h-4 w-4" />
        </button>
        <button
          onClick={() => handleDeleteEnvelope(env.id, env.name)}
          className="p-2 text-app-text-secondary hover:text-red-500 hover:bg-red-900/20 rounded-lg"
        >
          <Trash2 className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// SettingsPage
// ---------------------------------------------------------------------------

export default function SettingsPage() {
  const { user } = useAuth();
  const { budgets, currentBudgetId } = useBudget();
  const { anonymousMode, anonymousModeReady, setAnonymousMode } = useAnonymousMode();
  const { currency, setCurrency } = useCurrency();
  const symbol = getCurrencySymbol(currency);
  const router = useRouter();
  const {
    permission,
    requestPermission,
    disableNotifications,
    loading: notifLoading,
  } = useNotifications();
  const [dbNotifEnabled, setDbNotifEnabled] = useState(false);
  const [imgError, setImgError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [anonymousModeSaving, setAnonymousModeSaving] = useState(false);

  // Account deletion state
  const [showDeleteAccountConfirm, setShowDeleteAccountConfirm] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const [deleteAccountError, setDeleteAccountError] = useState("");

  const [settings, setSettings] = useState<UserSettings>({ ...DEFAULT_USER_SETTINGS });
  const [envelopes, setEnvelopes] = useState<Envelope[]>([]);

  // Config du « mois budgétaire personnalisé » dérivée des réglages.
  const customMonthConfig = useMemo(() => getCustomMonthConfig(settings), [settings]);

  // ── Mois budgétaire personnalisé ────────────────────────────────────────
  const [customMonthSaving, setCustomMonthSaving] = useState(false);
  const [overrideMonthInput, setOverrideMonthInput] = useState("");
  const [overrideDayInput, setOverrideDayInput] = useState(25);

  const handleToggleCustomMonth = async () => {
    if (!user || customMonthSaving) return;
    const previous = settings.customMonthEnabled === true;
    const next = !previous;
    setSettings((current) => ({ ...current, customMonthEnabled: next }));
    setCustomMonthSaving(true);
    try {
      await saveSettingsForBudget(user.uid, currentBudgetId, { customMonthEnabled: next });
      logger.info(`settings.handleToggleCustomMonth: customMonthEnabled → ${next}`);
    } catch (error) {
      setSettings((current) => ({ ...current, customMonthEnabled: previous }));
      void reportSyncIssue("Erreur sauvegarde mois budgétaire", error, { budgetId: currentBudgetId });
    } finally {
      setCustomMonthSaving(false);
    }
  };

  const handleCustomMonthStartDayChange = async (day: number) => {
    if (!user || customMonthSaving) return;
    const previous = settings.customMonthStartDay;
    setSettings((current) => ({ ...current, customMonthStartDay: day }));
    setCustomMonthSaving(true);
    try {
      await saveSettingsForBudget(user.uid, currentBudgetId, { customMonthStartDay: day });
    } catch (error) {
      setSettings((current) => ({ ...current, customMonthStartDay: previous }));
      void reportSyncIssue("Erreur sauvegarde jour de paie", error, { budgetId: currentBudgetId });
    } finally {
      setCustomMonthSaving(false);
    }
  };

  const handleCustomMonthOverride = async (monthKey: string, day: number | null) => {
    if (!user || customMonthSaving) return;
    const currentOverrides = { ...(settings.customMonthStartOverrides ?? {}) };
    if (day === null) {
      delete currentOverrides[monthKey];
    } else {
      currentOverrides[monthKey] = day;
    }
    setSettings((current) => ({
      ...current,
      customMonthStartOverrides: currentOverrides,
    }));
    setCustomMonthSaving(true);
    try {
      await saveSettingsForBudget(user.uid, currentBudgetId, { customMonthStartOverrides: currentOverrides });
    } catch (error) {
      setSettings((current) => ({
        ...current,
        customMonthStartOverrides: settings.customMonthStartOverrides ?? {},
      }));
      void reportSyncIssue("Erreur sauvegarde surcharge de mois", error, { budgetId: currentBudgetId });
    } finally {
      setCustomMonthSaving(false);
    }
  };

  const handleAddCustomMonthOverride = () => {
    const monthKey = overrideMonthInput; // "YYYY-MM" (input type="month")
    if (!/^\d{4}-\d{2}$/.test(monthKey)) return;
    const day = Math.min(Math.max(Math.round(overrideDayInput), 1), 28);
    void handleCustomMonthOverride(monthKey, day);
    setOverrideMonthInput("");
  };
  const latestDetailedItemsRef = useRef({
    fixedCostsItems: DEFAULT_USER_SETTINGS.fixedCostsItems,
    savingsItems: DEFAULT_USER_SETTINGS.savingsItems,
  });

  // Modal state — individual form fields are managed inside TemporaryEnvelopeForm.
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingEnvelope, setEditingEnvelope] = useState<Envelope | null>(null);

  // Delete-envelope modal state
  const [showDeleteEnvelopeModal, setShowDeleteEnvelopeModal] = useState(false);
  const [deletingEnvelope, setDeletingEnvelope] = useState<Envelope | null>(null);
  const [linkedTransactions, setLinkedTransactions] = useState<Transaction[]>([]);
  const [isLoadingLinkedTx, setIsLoadingLinkedTx] = useState(false);

  // DnD sensors
  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  // ---------------------------------------------------------------------------
  // Derived lists
  // ---------------------------------------------------------------------------

  const permanentEnvelopes = useMemo(
    () => envelopes.filter((e) => !e.isTemporary),
    [envelopes],
  );

  const temporaryEnvelopes = useMemo(
    () => envelopes.filter((e) => e.isTemporary === true),
    [envelopes],
  );

  // Pre-computed budget headroom fed into the form for the availability indicator.
  // Temporary envelopes are intentionally excluded from this calculation.
  const budgetAvailable = useMemo(() => {
    const effectiveFixed = settings.fixedCostsDetailedEnabled
      ? computeDetailedTotal(settings.fixedCostsItems)
      : settings.fixedCosts;
    const effectiveSav = settings.savingsDetailedEnabled
      ? computeDetailedTotal(settings.savingsItems)
      : settings.monthlySavings;
    const otherTotal = permanentEnvelopes
      .filter((e) => !editingEnvelope || e.id !== editingEnvelope.id)
      .reduce((sum, e) => sum + e.budget, 0);
    return settings.monthlyIncome - effectiveFixed - effectiveSav - otherTotal;
  }, [editingEnvelope, permanentEnvelopes, settings]);

  // ---------------------------------------------------------------------------
  // Data fetching
  // ---------------------------------------------------------------------------

  const fetchData = async () => {
    if (!user) return;
    try {
      // Settings — variante budget : le doc du budget courant (legacy pour le défaut).
      const loaded = await loadSettingsForBudget(user.uid, currentBudgetId);
      // Un changement programmé a pu prendre effet depuis la dernière écriture.
      setSettings(settingsWithActiveAmounts(loaded, todayDayString()));

      // Notification preference
      const userRef = doc(db, "users", user.uid);
      const userSnap = await getDoc(userRef);
      setDbNotifEnabled(userSnap.exists() ? userSnap.data().notificationsEnabled === true : false);

      // Envelopes
      const envSnap = await getDocs(envelopesCollectionRef(user.uid, currentBudgetId));
      const list: Envelope[] = [];
      envSnap.forEach((d) => list.push({ id: d.id, ...d.data() } as Envelope));
      list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      setEnvelopes(list);
    } catch (error) {
      void reportSyncIssue("Erreur chargement", error, { budgetId: currentBudgetId });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, [user, currentBudgetId]);

  useEffect(() => {
    latestDetailedItemsRef.current = {
      fixedCostsItems: settings.fixedCostsItems,
      savingsItems: settings.savingsItems,
    };
  }, [settings.fixedCostsItems, settings.savingsItems]);

  useEffect(() => {
    if (!anonymousModeReady) {
      return;
    }

    setSettings((current) =>
      current.anonymousMode === anonymousMode ? current : { ...current, anonymousMode },
    );
  }, [anonymousMode, anonymousModeReady]);

  // ---------------------------------------------------------------------------
  // Settings handlers
  // ---------------------------------------------------------------------------

  // ── Salaire, charges fixes et épargne ───────────────────────────────────

  const [openAmount, setOpenAmount] = useState<{ category: BudgetCategory; itemId?: string } | null>(null);
  const [savedChange, setSavedChange] = useState<{
    label: string;
    category: BudgetCategory;
    budgetId: typeof currentBudgetId;
    saved: SavedBudgetChange | null;
  } | null>(null);

  // Une fiche ou un « Annuler » ne vaut que pour le budget où il a été ouvert.
  useEffect(() => {
    setOpenAmount(null);
    setSavedChange(null);
  }, [currentBudgetId]);

  useEffect(() => {
    if (!savedChange) return;
    const timer = setTimeout(() => setSavedChange(null), 10_000);
    return () => clearTimeout(timer);
  }, [savedChange]);

  /**
   * Chaque écriture relit puis réécrit le document : les enchaîner évite que
   * deux saisies rapprochées s'écrasent.
   */
  const budgetWrites = useRef<Promise<unknown>>(Promise.resolve());
  const enqueueBudgetWrite = <T,>(write: () => Promise<T>): Promise<T> => {
    const next = budgetWrites.current.then(write, write);
    budgetWrites.current = next.catch(() => undefined);
    return next;
  };

  const axisStates = useMemo(() => {
    const today = todayDayString();
    const axis = (category: BudgetCategory): BudgetAxisState => ({
      category,
      history: timelineFor(category, settings),
      flat: flatBudgetStateFrom(settings),
      today,
      config: customMonthConfig,
    });
    return { income: axis("income"), fixedCosts: axis("fixedCosts"), savings: axis("savings") };
  }, [settings, customMonthConfig]);

  const budgetName =
    currentBudgetId === DEFAULT_BUDGET_ID
      ? DEFAULT_BUDGET_LABEL
      : budgets.find((budget) => budget.id === currentBudgetId)?.name ?? DEFAULT_BUDGET_LABEL;

  const handleStepChange = async (
    category: BudgetCategory,
    change: BudgetStepChange,
    itemId?: string,
  ) => {
    if (!user) return;
    const budgetId = currentBudgetId;
    try {
      const saved = await enqueueBudgetWrite(() =>
        saveBudgetStepChange(user.uid, budgetId, category, change, itemId),
      );
      if (!saved) return;
      setSettings((current) => ({ ...current, ...saved.patch }));
      const label =
        change.kind === "removePeriod"
          ? "Changement supprimé"
          : change.kind === "fromMonth" || change.kind === "fromBeginning"
            ? "Changement enregistré"
            : "Montant corrigé";
      setSavedChange({ label, category, budgetId, saved });
    } catch (error) {
      void reportSyncIssue(`Erreur mise à jour ${category}`, error, { budgetId });
    }
  };

  const handleUndoChange = async () => {
    if (!user || !savedChange?.saved) return;
    const { category, budgetId, saved } = savedChange;
    try {
      const restored = await enqueueBudgetWrite(() =>
        undoBudgetChange(user.uid, budgetId, category, saved),
      );
      if (restored) {
        setSettings((current) => ({ ...current, ...saved.previous }));
        setSavedChange(null);
      } else {
        setSavedChange({
          ...savedChange,
          label: "Ce montant a été modifié depuis, il n’a pas été rétabli.",
          saved: null,
        });
      }
    } catch (error) {
      void reportSyncIssue("Erreur annulation du changement", error, { budgetId });
    }
  };

  /** Bascule du mode détaillé : la nouvelle forme vaut à partir d'aujourd'hui. */
  const applyDatedBudgetEdit = async (
    category: BudgetCategory,
    operation: BudgetTimelineOperation,
  ) => {
    if (!user) return;
    const budgetId = currentBudgetId;
    try {
      const patch = await enqueueBudgetWrite(() =>
        saveBudgetOperationForBudget(user.uid, budgetId, category, operation),
      );
      if (patch) setSettings((current) => ({ ...current, ...patch }));
    } catch (error) {
      void reportSyncIssue(`Erreur mise à jour ${category}`, error, { budgetId });
    }
  };

  /**
   * Revenu variable : valeur par défaut des mois sans saisie, jamais
   * historisée (les revenus mensuels ont leur propre sous-collection).
   */
  const handleUpdateDefaultIncome = async (value: string) => {
    const monthlyIncome = parseFloat(value) || 0;
    setSettings((s) => ({ ...s, monthlyIncome }));
    if (!user) return;
    await enqueueBudgetWrite(() =>
      saveSettingsForBudget(user.uid, currentBudgetId, { monthlyIncome }),
    );
  };

  const handleToggleAnonymousMode = async () => {
    if (!user || anonymousModeSaving) {
      return;
    }

    const previousValue = settings.anonymousMode === true;
    const nextValue = !previousValue;

    setAnonymousModeSaving(true);
    setSettings((current) => ({ ...current, anonymousMode: nextValue }));
    setAnonymousMode(nextValue);

    try {
      await saveSettings(user.uid, { anonymousMode: nextValue });
      logger.info(`settings.handleToggleAnonymousMode: anonymousMode → ${nextValue}`);
    } catch (error) {
      setSettings((current) => ({ ...current, anonymousMode: previousValue }));
      setAnonymousMode(previousValue);
      void reportSyncIssue("Erreur mise à jour mode anonyme", error, { budgetId: currentBudgetId });
    } finally {
      setAnonymousModeSaving(false);
    }
  };

  const handleToggleFixedIncome = async () => {
    if (!user) return;

    const nextValue = !settings.isFixedIncome;

    if (nextValue) {
      // Switching from variable to fixed: warn that per-month entries are preserved but ignored.
      const confirmed = window.confirm(
        "En passant en salaire fixe, vos revenus mois par mois seront conservés mais ignorés. " +
        "Le montant global ci-dessous sera utilisé pour tous les mois. Continuer ?",
      );
      if (!confirmed) return;
    }

    setSettings((s) => ({ ...s, isFixedIncome: nextValue }));

    try {
      await saveSettingsForBudget(user.uid, currentBudgetId, { isFixedIncome: nextValue });
      logger.info(`settings.handleToggleFixedIncome: isFixedIncome → ${nextValue}`);
    } catch (error) {
      setSettings((s) => ({ ...s, isFixedIncome: !nextValue }));
      void reportSyncIssue("Erreur mise à jour type de revenu", error, { budgetId: currentBudgetId });
    }
  };

  const handleCurrencyChange = async (newCode: CurrencyCode) => {
    if (!user) return;
    setCurrency(newCode);
    await saveSettings(user.uid, { currency: newCode });
  };

  // ---------------------------------------------------------------------------
  // Entry points for future detailed-mode UI
  // (Phase 2 wiring — no UI yet, handlers are ready for Phase 3+)
  // ---------------------------------------------------------------------------

  /**
   * Toggles a detailed-mode flag.
   *
   * The invariant "flag is false when items list is empty" is enforced locally
   * via `resolveDetailedEnabled` (mirrors the write-time rule in saveSettings).
   * This prevents the UI from briefly showing an inconsistent state before the
   * Firestore write completes.
   */
  const handleUpdateDetailedEnabled = async (
    field: "fixedCostsDetailedEnabled" | "savingsDetailedEnabled",
    value: boolean,
  ) => {
    const itemsField =
      field === "fixedCostsDetailedEnabled" ? "fixedCostsItems" : "savingsItems";
    const latestItems = latestDetailedItemsRef.current[itemsField];
    const resolvedValue = resolveDetailedEnabled(value, latestItems);
    logger.info(`settings.handleUpdateDetailedEnabled: ${field} → ${resolvedValue}`);
    setSettings((s) => ({ ...s, [field]: resolvedValue }));
    if (!user) return;

    // Le drapeau et les lignes forment un tout versionné : activer fige le
    // total = somme des lignes, désactiver fige l'état « avant » sur la
    // timeline (aucune perte de lignes dans les deux sens).
    if (resolvedValue) {
      await applyDatedBudgetEdit(detailedCategoryFor(field), {
        kind: "replaceContent",
        total: computeDetailedTotal(latestItems),
        detailedEnabled: true,
        items: latestItems,
      });
      return;
    }

    await applyDatedBudgetEdit(detailedCategoryFor(field), {
      kind: "setDetailedEnabled",
      enabled: false,
    });
  };

  const handleToggleDetailedBudget = async (
    field: "fixedCostsDetailedEnabled" | "savingsDetailedEnabled",
  ) => {
    const itemsField =
      field === "fixedCostsDetailedEnabled" ? "fixedCostsItems" : "savingsItems";
    const latestItems = latestDetailedItemsRef.current[itemsField];

    if (settings[field]) {
      await handleUpdateDetailedEnabled(field, false);
      return;
    }

    const nextItems = latestItems.length > 0 ? latestItems : [createEmptyBudgetSubItem()];
    const nextEnabled = resolveDetailedEnabled(true, nextItems);

    latestDetailedItemsRef.current = {
      ...latestDetailedItemsRef.current,
      [itemsField]: nextItems,
    };

    setSettings((current) => ({
      ...current,
      [itemsField]: nextItems,
      [field]: nextEnabled,
    }));

    if (user) {
      await applyDatedBudgetEdit(detailedCategoryFor(field), {
        kind: "replaceContent",
        total: computeDetailedTotal(nextItems),
        detailedEnabled: nextEnabled,
        items: nextItems,
      });
    }
  };

  /**
   * Ajout, nom et suppression d'un poste. Les montants passent par la fiche du
   * poste ; les changements programmés reçoivent la même liste.
   */
  const handleUpdateSubItems = async (
    field: "fixedCostsItems" | "savingsItems",
    items: BudgetSubItem[],
  ) => {
    latestDetailedItemsRef.current = { ...latestDetailedItemsRef.current, [field]: items };
    const flagField =
      field === "fixedCostsItems" ? "fixedCostsDetailedEnabled" : "savingsDetailedEnabled";
    setSettings((s) => ({
      ...s,
      [field]: items,
      // Mirror the write-time invariant locally.
      [flagField]: items.length > 0 ? s[flagField] : false,
    }));
    if (!user) return;
    const budgetId = currentBudgetId;
    try {
      const saved = await enqueueBudgetWrite(() =>
        saveBudgetItemList(user.uid, budgetId, itemsCategoryFor(field), items),
      );
      // Une frappe plus récente fera foi : ne pas réafficher l'ancienne.
      if (saved && latestDetailedItemsRef.current[field] === items) {
        setSettings((current) => ({ ...current, ...saved.patch }));
      }
    } catch (error) {
      void reportSyncIssue("Erreur mise à jour des postes", error, { budgetId });
    }
  };

  // ---------------------------------------------------------------------------
  // Envelope handlers
  // ---------------------------------------------------------------------------

  const openModal = (env?: Envelope) => {
    setEditingEnvelope(env ?? null);
    setIsModalOpen(true);
  };

  const handleSaveEnvelope = async (values: EnvelopeFormValues) => {
    if (!user) return;
    const numBudget = parseFloat(values.budget);

    // --- Validation côté client ---
    const nameCheck = validateEnvelopeNameWithMessage(values.name);
    if (!nameCheck.valid) {
      alert(nameCheck.message);
      return;
    }

    if (!editingEnvelope) {
      const quotaCheck = checkEnvelopeQuota(envelopes.length);
      if (!quotaCheck.allowed) {
        alert(quotaCheck.message);
        return;
      }
    }

    try {
      if (editingEnvelope) {
        // Update — always persist isTemporary + activeMonths explicitly.
        await updateDoc(envelopeDocRef(user.uid, currentBudgetId, editingEnvelope.id), {
          name: values.name,
          budget: numBudget,
          icon: values.icon,
          color: values.color,
          isTemporary: values.isTemporary,
          activeMonths: values.activeMonths,
          updatedAt: new Date().toISOString(),
        });
        setEnvelopes((prev) =>
          prev.map((e) =>
            e.id === editingEnvelope.id
              ? {
                  ...e,
                  name: values.name,
                  budget: numBudget,
                  icon: values.icon,
                  color: values.color,
                  isTemporary: values.isTemporary,
                  activeMonths: values.activeMonths,
                }
              : e,
          ),
        );
      } else {
        // Create — isTemporary and activeMonths are written from the form.
        // Uses a batch so the counter increment is atomic with the envelope
        // creation. Firestore rules check getAfter() on the counter document,
        // so they must be in the same write batch.
        const newOrder = envelopes.length;
        const nowISO = new Date().toISOString();

        const batch = writeBatch(db);
        const newEnvRef = doc(envelopesCollectionRef(user.uid, currentBudgetId));
        const counterRef = doc(db, "counters", user.uid);

        batch.set(newEnvRef, {
          name: values.name,
          budget: numBudget,
          icon: values.icon,
          color: values.color,
          isTemporary: values.isTemporary,
          activeMonths: values.activeMonths,
          spent: 0,
          order: newOrder,
          createdAt: nowISO,
          updatedAt: nowISO,
        });

        batch.set(counterRef, { [envelopeCountField(currentBudgetId)]: increment(1) }, { merge: true });

        await batch.commit();

        setEnvelopes((prev) => [
          ...prev,
          {
            id: newEnvRef.id,
            name: values.name,
            budget: numBudget,
            icon: values.icon,
            color: values.color,
            isTemporary: values.isTemporary,
            activeMonths: values.activeMonths,
            order: newOrder,
          },
        ]);
      }
      setIsModalOpen(false);
    } catch (error) {
      void reportSyncIssue("Erreur sauvegarde enveloppe", error, { budgetId: currentBudgetId });
    }
  };

  const handleDeleteEnvelope = async (id: string, _name: string) => {
    if (!user) return;
    const env = envelopes.find((e) => e.id === id);
    if (!env) return;

    setDeletingEnvelope(env);
    setIsLoadingLinkedTx(true);
    setShowDeleteEnvelopeModal(true);

    try {
      const txs = await fetchLinkedTransactions(user.uid, id, currentBudgetId);
      setLinkedTransactions(txs);
    } catch (error) {
      void reportSyncIssue("Erreur chargement transactions", error, { budgetId: currentBudgetId });
      setLinkedTransactions([]);
    } finally {
      setIsLoadingLinkedTx(false);
    }
  };

  const handleMigrateToExisting = async (targetEnvelopeId: string) => {
    if (!user || !deletingEnvelope) return;
    await migrateTransactionsToExisting(user.uid, deletingEnvelope.id, targetEnvelopeId, currentBudgetId);
    setEnvelopes((prev) => prev.filter((e) => e.id !== deletingEnvelope.id));
    setShowDeleteEnvelopeModal(false);
    setDeletingEnvelope(null);
  };

  const handleCreateAndMigrate = async (name: string, budget: number) => {
    if (!user || !deletingEnvelope) return;
    const newId = await createEnvelopeAndMigrate(user.uid, deletingEnvelope.id, {
      name,
      budget,
      icon: deletingEnvelope.icon,
      color: deletingEnvelope.color,
    }, currentBudgetId);
    // Add the new envelope to local state
    setEnvelopes((prev) => {
      const filtered = prev.filter((e) => e.id !== deletingEnvelope.id);
      return [
        ...filtered,
        {
          id: newId,
          name,
          budget,
          icon: deletingEnvelope.icon,
          color: deletingEnvelope.color,
          order: Date.now(),
        } as Envelope,
      ];
    });
    setShowDeleteEnvelopeModal(false);
    setDeletingEnvelope(null);
  };

  const handleDeleteAllTransactions = async () => {
    if (!user || !deletingEnvelope) return;
    await deleteEnvelopeAndTransactions(
      user.uid,
      deletingEnvelope.id,
      linkedTransactions,
      customMonthConfig,
      currentBudgetId,
    );
    setEnvelopes((prev) => prev.filter((e) => e.id !== deletingEnvelope.id));
    setShowDeleteEnvelopeModal(false);
    setDeletingEnvelope(null);
  };

  const handleDeleteAccount = async () => {
    if (!user) return;
    setIsDeletingAccount(true);
    setDeleteAccountError("");
    try {
      // Récupérer le token AVANT de sign out (le token JWT reste valide 1h)
      const token = await user.getIdToken();

      // Sign out en local d'abord — tant que le compte existe encore côté Auth,
      // cette opération réussit sans erreur.
      await signOut(auth);

      // Maintenant que l'état local est nettoyé, supprimer le compte côté serveur.
      // Le token JWT est encore valide même après le signOut local.
      const response = await fetch("/api/account/delete", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${token}`,
          "Content-Type": "application/json",
        },
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "Échec de la suppression du compte.");
      }

      // Rediriger vers l'accueil — le ProtectedLayout verra user=null
      // et redirigera automatiquement vers /login.
      router.push("/");
    } catch (error) {
      void reportSyncIssue("Suppression du compte", error, { background: true });
      setDeleteAccountError(
        error instanceof Error ? error.message : "Erreur lors de la suppression."
      );
      setIsDeletingAccount(false);
      setShowDeleteAccountConfirm(false);
      setDeleteConfirmText("");
    }
  };

  // DnD reordering — operates only on permanent envelopes.
  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    if (active.id === over?.id) return;

    setEnvelopes((items) => {
      const permanent = items.filter((e) => !e.isTemporary);
      const temporary = items.filter((e) => e.isTemporary === true);

      const oldIndex = permanent.findIndex((i) => i.id === active.id);
      const newIndex = permanent.findIndex((i) => i.id === over?.id);
      const reordered = arrayMove(permanent, oldIndex, newIndex);
      reordered.forEach((item, idx) => { item.order = idx; });

      // Persist the new order
      const batch = writeBatch(db);
      reordered.forEach((env) => {
        if (user) {
          batch.update(envelopeDocRef(user.uid, currentBudgetId, env.id), { order: env.order });
        }
      });
      batch.commit().catch((err) => reportSyncIssue("Erreur ordre enveloppes", err, { budgetId: currentBudgetId }));

      return [...reordered, ...temporary];
    });
  };

  // ---------------------------------------------------------------------------
  // Budget calculations for the overview section
  // ---------------------------------------------------------------------------

  const effectiveFixedCosts = settings.fixedCostsDetailedEnabled
    ? computeDetailedTotal(settings.fixedCostsItems)
    : settings.fixedCosts;
  const effectiveSavings = settings.savingsDetailedEnabled
    ? computeDetailedTotal(settings.savingsItems)
    : settings.monthlySavings;
  const totalEnvelopes = permanentEnvelopes.reduce((acc, e) => acc + e.budget, 0);
  const remainingBudget =
    settings.monthlyIncome - effectiveFixedCosts - effectiveSavings - totalEnvelopes;
  const isOverBudget = remainingBudget < 0;

  // ---------------------------------------------------------------------------
  // Form initial values (re-computed each time the modal opens)
  // ---------------------------------------------------------------------------

  const formInitialValues: EnvelopeFormValues = editingEnvelope
    ? {
        name: editingEnvelope.name,
        budget: editingEnvelope.budget.toString(),
        icon: editingEnvelope.icon,
        color: editingEnvelope.color,
        isTemporary: editingEnvelope.isTemporary ?? false,
        activeMonths: editingEnvelope.activeMonths ?? [],
      }
    : {
        name: "",
        budget: "",
        icon: "ShoppingCart",
        color: COLORS[0],
        isTemporary: false,
        activeMonths: [],
      };

  const changeToast = savedChange && (
    <div
      role="status"
      className="fixed inset-x-4 bottom-4 z-[60] mx-auto flex max-w-md items-center justify-between gap-3 rounded-2xl bg-app-text py-1 pl-4 pr-2 text-sm text-app-bg shadow-2xl"
    >
      <span className="py-2">{savedChange.label}</span>
      {savedChange.saved && (
        <button
          type="button"
          onClick={() => void handleUndoChange()}
          className="min-h-11 px-3 font-bold underline focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
        >
          Annuler
        </button>
      )}
    </div>
  );

  // ---------------------------------------------------------------------------
  // Loading state
  // ---------------------------------------------------------------------------

  if (loading) {
    return <div className="min-h-screen bg-app-bg text-app-text p-8">Chargement...</div>;
  }

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  return (
    <div className="min-h-screen bg-app-bg text-app-text p-4 pb-20">
      {/* Header */}
      <header className="flex items-center gap-4 mb-8">
        <button
          onClick={() => router.back()}
          className="p-2 bg-app-surface rounded-full hover:bg-app-surface transition-colors"
        >
          <MoveLeft className="h-6 w-6" />
        </button>
        <h1 className="text-2xl font-bold">Paramètres</h1>
      </header>

      <div className="max-w-3xl mx-auto space-y-8">

        {/* ── Profil ── */}
        <section className="bg-app-surface/50 border border-app-border rounded-2xl p-6">
          <h2 className="text-xl font-bold mb-4">Profil</h2>
          <div className="flex items-center gap-4">
            {user?.photoURL && !imgError ? (
              <img
                src={user.photoURL}
                referrerPolicy="no-referrer"
                className="w-14 h-14 rounded-full object-cover"
                alt="avatar"
                onError={() => setImgError(true)}
              />
            ) : (
              <div className="w-14 h-14 rounded-full bg-amber-500 flex items-center justify-center text-black font-bold text-lg">
                {getInitials(user?.displayName ?? null, user?.email ?? null)}
              </div>
            )}
            <div className="min-w-0">
              <p className="font-bold text-app-text truncate">
                {user?.displayName || "Utilisateur"}
              </p>
              <p className="text-sm text-app-text-secondary truncate">
                {user?.email || "Aucun email"}
              </p>
            </div>
          </div>
        </section>

        <BudgetManager />

        {/* ── Soutenir le développeur ── */}
        <section className="bg-app-surface/50 border border-amber-500/30 rounded-2xl p-6 bg-gradient-to-br from-amber-50/40 to-transparent dark:from-amber-950/20 dark:to-transparent">
          <div className="flex items-start gap-4">
            <div className="w-12 h-12 rounded-full bg-amber-100 dark:bg-amber-900/50 flex items-center justify-center text-2xl shrink-0">
              ☕️
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="text-lg font-bold text-app-text mb-1">
                Soutenir le développeur
              </h2>
              <p className="text-sm text-app-text-secondary mb-4 leading-relaxed">
                Chaque café offert m&apos;aide à rester éveillé pour traquer les bugs et améliorer l&apos;application. Merci pour votre soutien ! 🚀
              </p>
              <a
                href={DONATION_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-semibold text-sm transition-all duration-200 hover:shadow-lg hover:shadow-amber-500/25 active:scale-95"
              >
                <Coffee className="w-4 h-4" />
                Offrez-moi un café
              </a>
            </div>
          </div>
        </section>

        {/* ── Apparence ── */}
        <section className="bg-app-surface/50 border border-app-border rounded-2xl p-6">
          <h2 className="text-xl font-bold mb-4">Apparence</h2>
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-medium text-app-text">Thème</h3>
              <p className="text-sm text-app-text-secondary">
                Basculer entre mode clair et mode sombre.
              </p>
            </div>
            <ThemeToggle />
          </div>


        </section>

        {/* ── Monnaie ── */}
        <section className="bg-app-surface/50 border border-app-border rounded-2xl p-6">
          <h2 className="text-xl font-bold mb-4">Monnaie</h2>
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <h3 className="font-medium text-app-text whitespace-nowrap">Devise d&apos;affichage</h3>
              <p className="text-sm text-app-text-secondary whitespace-nowrap">
                Les montants sont affichés dans cette devise (sans conversion).
              </p>
            </div>
            <div className="relative shrink-0">
              <select
                value={currency}
                onChange={(e) => {
                  void handleCurrencyChange(e.target.value as CurrencyCode);
                }}
                className="appearance-none bg-app-bg border border-app-border rounded-lg pl-3 pr-8 py-2 text-sm font-medium focus:ring-2 focus:ring-amber-500 outline-none cursor-pointer"
              >
                {SUPPORTED_CURRENCIES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.symbol} - {c.name}
                  </option>
                ))}
              </select>
              {/* Chevron personnalisé */}
              <svg
                className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 h-4 w-4 text-app-text-secondary"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="m6 9 6 6 6-6" />
              </svg>
            </div>
          </div>
        </section>

        {/* ── Mois budgétaire personnalisé ── */}
        <section className="bg-app-surface/50 border border-app-border rounded-2xl p-6">
          <h2 className="text-xl font-bold mb-4">Mois budgétaire</h2>
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <h3 className="font-medium text-app-text">Commencer le budget le premier jour du mois</h3>
              <p className="text-sm text-app-text-secondary">
                Activé par défaut : le mois budgétaire démarre le 1er du mois.
                Décochez pour le faire démarrer le jour de tombée de votre salaire
                (le jour est conservé si vous réactivez). Tous les calculs
                (dashboard, historique, évolution, prévisions) suivent cette période.
              </p>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <span className="text-sm text-app-text-secondary">
                {settings.customMonthEnabled ? "Jour personnalisé" : "1er du mois"}
              </span>
              <button
                type="button"
                role="switch"
                aria-label="Mois budgétaire personnalisé"
                aria-checked={!settings.customMonthEnabled}
                onClick={() => {
                  void handleToggleCustomMonth();
                }}
                disabled={customMonthSaving}
                className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors ${
                  !settings.customMonthEnabled ? "bg-amber-500" : "bg-zinc-700"
                } ${customMonthSaving ? "opacity-60 cursor-not-allowed" : "cursor-pointer"}`}
              >
                <span
                  className={`inline-block h-5 w-5 rounded-full bg-white transition-transform ${
                    !settings.customMonthEnabled ? "translate-x-6" : "translate-x-1"
                  }`}
                />
              </button>
            </div>
          </div>

          {settings.customMonthEnabled && (
            <div className="mt-4 space-y-4 border-t border-app-border pt-4">
              {/* Jour de paie commun */}
              <div className="flex items-center justify-between gap-4 flex-wrap">
                <div className="min-w-0">
                  <h4 className="font-medium text-app-text">Jour de paie (tous les mois)</h4>
                  <p className="text-sm text-app-text-secondary">
                    Jour du mois où votre salaire tombe, de 1 à 28.
                  </p>
                </div>
                <select
                  aria-label="Jour de paie"
                  value={settings.customMonthStartDay ?? 1}
                  onChange={(e) => {
                    void handleCustomMonthStartDayChange(Number(e.target.value));
                  }}
                  disabled={customMonthSaving}
                  className="bg-app-bg border border-app-border rounded-lg px-3 py-2 text-sm text-app-text"
                >
                  {Array.from({ length: 28 }, (_, i) => i + 1).map((day) => (
                    <option key={day} value={day}>
                      {day}
                    </option>
                  ))}
                </select>
              </div>

              {/* Surcharges par mois */}
              <div>
                <h4 className="font-medium text-app-text">Jour spécifique pour un mois</h4>
                <p className="text-sm text-app-text-secondary mb-2">
                  Optionnel : forcez un jour différent pour un mois donné.
                </p>
                <div className="space-y-2">
                  {Object.entries(settings.customMonthStartOverrides ?? {})
                    .sort(([a], [b]) => a.localeCompare(b))
                    .map(([monthKey, day]) => (
                      <div
                        key={monthKey}
                        className="flex items-center justify-between gap-2 bg-app-bg/50 border border-app-border rounded-lg px-3 py-2"
                      >
                        <span className="text-sm text-app-text font-mono">{monthKey}</span>
                        <div className="flex items-center gap-2">
                          <select
                            aria-label={`Jour de paie pour ${monthKey}`}
                            value={day}
                            onChange={(e) => {
                              void handleCustomMonthOverride(monthKey, Number(e.target.value));
                            }}
                            disabled={customMonthSaving}
                            className="bg-app-bg border border-app-border rounded-lg px-2 py-1 text-sm text-app-text"
                          >
                            {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
                              <option key={d} value={d}>
                                {d}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => {
                              void handleCustomMonthOverride(monthKey, null);
                            }}
                            disabled={customMonthSaving}
                            className="text-sm text-red-400 hover:text-red-300 px-2 py-1"
                            aria-label={`Supprimer la surcharge de ${monthKey}`}
                          >
                            Supprimer
                          </button>
                        </div>
                      </div>
                    ))}
                </div>
                <div className="flex items-center gap-2 mt-2 flex-wrap">
                  <input
                    type="month"
                    aria-label="Mois de la surcharge"
                    value={overrideMonthInput}
                    onChange={(e) => setOverrideMonthInput(e.target.value)}
                    className="bg-app-bg border border-app-border rounded-lg px-3 py-2 text-sm text-app-text"
                  />
                  <select
                    aria-label="Jour de la surcharge"
                    value={overrideDayInput}
                    onChange={(e) => setOverrideDayInput(Number(e.target.value))}
                    className="bg-app-bg border border-app-border rounded-lg px-2 py-2 text-sm text-app-text"
                  >
                    {Array.from({ length: 28 }, (_, i) => i + 1).map((day) => (
                      <option key={day} value={day}>
                        {day}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={handleAddCustomMonthOverride}
                    disabled={customMonthSaving || !/^\d{4}-\d{2}$/.test(overrideMonthInput)}
                    className="px-3 py-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-lg text-sm font-medium transition-colors"
                  >
                    Ajouter
                  </button>
                </div>
              </div>

              {/* Aperçu de la période courante */}
              {(() => {
                const now = new Date();
                const nowKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
                const currentKey = budgetMonthKeyForDate(nowKey, customMonthConfig);
                const period = budgetPeriod(currentKey, customMonthConfig);
                return (
                  <p className="text-xs text-app-text-secondary">
                    {isCustomMonthActive(customMonthConfig)
                      ? `Aperçu : votre mois budgétaire en cours s'étend ${formatMonthRangeLabel(period.start, period.end)}.`
                      : "Aperçu : choisissez un jour de paie différent de 1 pour activer le découpage personnalisé."}
                  </p>
                );
              })()}
            </div>
          )}
        </section>

        {/* ── Confidentialité ── */}
        <section className="bg-app-surface/50 border border-app-border rounded-2xl p-6">
          <h2 className="text-xl font-bold mb-4">Confidentialité</h2>
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <h3 className="font-medium text-app-text">Mode anonyme</h3>
              <p className="text-sm text-app-text-secondary">
                Masque les montants affichés dans l&apos;interface web pour protéger la
                confidentialité visuelle. Cette option ne modifie jamais les calculs.
              </p>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <span className="text-sm text-app-text-secondary">
                {settings.anonymousMode ? "Activé" : "Désactivé"}
              </span>
              <button
                type="button"
                role="switch"
                aria-label="Mode anonyme"
                aria-checked={settings.anonymousMode}
                onClick={() => {
                  void handleToggleAnonymousMode();
                }}
                disabled={!anonymousModeReady || anonymousModeSaving}
                className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors ${
                  settings.anonymousMode ? "bg-amber-500" : "bg-zinc-700"
                } ${
                  !anonymousModeReady || anonymousModeSaving
                    ? "opacity-60 cursor-not-allowed"
                    : "cursor-pointer"
                }`}
              >
                <span
                  className={`inline-block h-5 w-5 rounded-full bg-white transition-transform ${
                    settings.anonymousMode ? "translate-x-6" : "translate-x-1"
                  }`}
                />
              </button>
            </div>
          </div>
          <p className="mt-3 text-xs text-app-text-secondary">
            Le masquage complet des surfaces d&apos;affichage sera branché dans une phase suivante.
          </p>
        </section>

        {/* ── Suppression du compte ── */}
        <section className="bg-app-surface/50 border border-red-900/30 rounded-2xl p-6">
          <h2 className="text-xl font-bold mb-4 text-red-500">Zone dangereuse</h2>
          <div>
            <h3 className="font-medium text-app-text">Supprimer mon compte</h3>
            <p className="text-sm text-app-text-secondary mt-1 mb-4">
              Supprimez définitivement votre compte et toutes les données associées
              (enveloppes, transactions, paramètres). Cette action est irréversible.
            </p>
            <button
              onClick={() => setShowDeleteAccountConfirm(true)}
              className="px-4 py-2 bg-red-600 hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-lg font-medium transition-colors text-sm"
              disabled={isDeletingAccount}
            >
              {isDeletingAccount ? "Suppression en cours..." : "Supprimer mon compte"}
            </button>
            {deleteAccountError && (
              <p className="mt-3 text-sm text-red-400" role="alert">
                {deleteAccountError}
              </p>
            )}
          </div>
        </section>

        {/* ── Notifications ── */}
        <section className="bg-app-surface/50 border border-app-border rounded-2xl p-6">
          <h2 className="text-xl font-bold mb-4 flex items-center gap-2">
            <Bell className="h-5 w-5 text-amber-500" />
            Notifications
          </h2>
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-medium text-app-text">Rappel quotidien</h3>
              <p className="text-sm text-app-text-secondary">
                Recevez un rappel à 19h pour saisir vos dépenses.
              </p>
            </div>
            {permission === "granted" && dbNotifEnabled ? (
              <div className="flex items-center gap-2">
                <span className="flex items-center gap-2 text-green-500 text-sm font-medium bg-green-900/20 px-3 py-1.5 rounded-full border border-green-900/50">
                  <Check className="h-4 w-4" /> Activées
                </span>
                <button
                  onClick={async () => {
                    await disableNotifications();
                    setDbNotifEnabled(false);
                  }}
                  disabled={notifLoading}
                  className="text-app-text bg-zinc-700 hover:bg-zinc-600 px-3 py-1.5 rounded-lg text-sm transition-colors"
                >
                  Désactiver
                </button>
              </div>
            ) : (
              <button
                onClick={async () => {
                  await requestPermission();
                  if (Notification.permission === "granted") setDbNotifEnabled(true);
                }}
                disabled={notifLoading || permission === "denied"}
                className="flex items-center gap-2 px-4 py-2 bg-amber-500 hover:bg-amber-600 text-app-text rounded-lg font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {notifLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : "Activer"}
              </button>
            )}
          </div>
          {permission === "denied" && (
            <p className="text-xs text-red-400 mt-2">
              Les notifications sont bloquées dans votre navigateur. Veuillez les autoriser dans
              les paramètres du navigateur pour activer cette fonctionnalité.
            </p>
          )}
        </section>

        {/* ── Budget Global ── */}
        <section className="bg-app-surface/50 border border-app-border rounded-2xl p-6">
          <h2 className="text-xl font-bold mb-6 flex items-center gap-2">
            <Briefcase className="h-5 w-5 text-amber-500" />
            Budget Global
          </h2>
          <div className="space-y-4">

            {/* Type de revenu : Fixe ou Variable */}
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <h3 className="font-medium text-app-text">Type de revenu</h3>
                <p className="text-sm text-app-text-secondary">
                  {settings.isFixedIncome
                    ? "Ce montant sera utilisé pour tous les mois."
                    : "Ce montant sert de valeur par défaut. Ajustez le revenu mois par mois depuis le tableau de bord."}
                </p>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <span className="text-sm text-app-text-secondary">
                  {settings.isFixedIncome ? "Fixe" : "Variable"}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-label="Type de revenu"
                  aria-checked={!settings.isFixedIncome}
                  onClick={() => {
                    void handleToggleFixedIncome();
                  }}
                  className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors cursor-pointer ${
                    !settings.isFixedIncome ? "bg-amber-500" : "bg-zinc-700"
                  }`}
                >
                  <span
                    className={`inline-block h-5 w-5 rounded-full bg-white transition-transform ${
                      !settings.isFixedIncome ? "translate-x-6" : "translate-x-1"
                    }`}
                  />
                </button>
              </div>
            </div>

            {/* Message d'information en mode variable */}
            {!settings.isFixedIncome && (
              <div className="flex items-start gap-2 p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 text-sm text-app-text-secondary">
                <svg className="h-4 w-4 shrink-0 mt-0.5 text-amber-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10"/>
                  <line x1="12" y1="16" x2="12" y2="12"/>
                  <line x1="12" y1="8" x2="12.01" y2="8"/>
                </svg>
                <span>
                  Le revenu peut être saisi directement sur le dashboard, mois par mois.
                  Le montant ci-dessous sera utilisé comme valeur par défaut pour les mois sans saisie manuelle.
                </span>
              </div>
            )}

            {/* Revenus mensuels */}
            {settings.isFixedIncome ? (
              <BudgetAmountRow
                label={CATEGORY_TITLES.income}
                state={axisStates.income}
                onOpen={() => setOpenAmount({ category: "income" })}
              />
            ) : (
              <div>
                <label htmlFor="settings-monthly-income" className="block text-sm text-app-text-secondary mb-1">
                  Revenus (Salaire) par défaut
                </label>
                <div className="relative">
                  <input
                    id="settings-monthly-income"
                    type="number"
                    inputMode="decimal"
                    value={settings.monthlyIncome}
                    onChange={(e) => void handleUpdateDefaultIncome(e.target.value)}
                    className="no-spinner w-full bg-app-bg border border-app-border rounded-lg py-2 px-3 focus:ring-2 focus:ring-amber-500 outline-none"
                  />
                  <span className="absolute right-3 top-2 text-app-text-secondary">{symbol}</span>
                </div>
              </div>
            )}

            {/* Charges fixes — montant global ou détaillé */}
            <div>
              <div className="flex items-stretch gap-3">
                <div className="min-w-0 flex-1">
                  <BudgetAmountRow
                    label={CATEGORY_TITLES.fixedCosts}
                    state={axisStates.fixedCosts}
                    onOpen={() => setOpenAmount({ category: "fixedCosts" })}
                  />
                </div>
                <button
                  type="button"
                  onClick={() => handleToggleDetailedBudget("fixedCostsDetailedEnabled")}
                  aria-label="Détails des frais fixes"
                  aria-pressed={settings.fixedCostsDetailedEnabled}
                  className={`rounded-lg px-4 py-2 text-sm font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-amber-500 ${
                    settings.fixedCostsDetailedEnabled
                      ? "bg-amber-700 text-amber-50 hover:bg-amber-800"
                      : "bg-amber-400 text-black hover:bg-amber-500"
                  }`}
                >
                  Détails
                </button>
              </div>
              {settings.fixedCostsDetailedEnabled && (
                <p className="text-xs text-amber-400 mt-1">
                  Montant calculé automatiquement depuis les lignes détaillées.
                </p>
              )}
            </div>

            <BudgetDetailEditor
              label="Charges fixes détaillées"
              category="fixedCosts"
              enabled={settings.fixedCostsDetailedEnabled}
              items={settings.fixedCostsItems}
              aggregateAmount={settings.fixedCosts}
              variant="inline"
              onEnabledChange={(v) =>
                handleUpdateDetailedEnabled("fixedCostsDetailedEnabled", v)
              }
              onItemsChange={(items) =>
                handleUpdateSubItems("fixedCostsItems", items)
              }
              onOpenAmount={(item) => setOpenAmount({ category: "fixedCosts", itemId: item.id })}
            />

            {/* Épargne — montant global ou détaillé */}
            <div>
              <div className="flex items-stretch gap-3">
                <div className="min-w-0 flex-1">
                  <BudgetAmountRow
                    label={CATEGORY_TITLES.savings}
                    state={axisStates.savings}
                    onOpen={() => setOpenAmount({ category: "savings" })}
                  />
                </div>
                <button
                  type="button"
                  onClick={() => handleToggleDetailedBudget("savingsDetailedEnabled")}
                  aria-label="Détails de l'épargne souhaitée"
                  aria-pressed={settings.savingsDetailedEnabled}
                  className={`rounded-lg px-4 py-2 text-sm font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-amber-500 ${
                    settings.savingsDetailedEnabled
                      ? "bg-amber-700 text-amber-50 hover:bg-amber-800"
                      : "bg-amber-400 text-black hover:bg-amber-500"
                  }`}
                >
                  Détails
                </button>
              </div>
              {settings.savingsDetailedEnabled && (
                <p className="text-xs text-amber-400 mt-1">
                  Montant calculé automatiquement depuis les lignes détaillées.
                </p>
              )}
            </div>

            <BudgetDetailEditor
              label="Épargne détaillée"
              category="savings"
              enabled={settings.savingsDetailedEnabled}
              items={settings.savingsItems}
              aggregateAmount={settings.monthlySavings}
              variant="inline"
              onEnabledChange={(v) =>
                handleUpdateDetailedEnabled("savingsDetailedEnabled", v)
              }
              onItemsChange={(items) =>
                handleUpdateSubItems("savingsItems", items)
              }
              onOpenAmount={(item) => setOpenAmount({ category: "savings", itemId: item.id })}
            />

            {/* Balance indicator */}
            <div
              className={`mt-6 p-4 rounded-xl border ${
                isOverBudget
                  ? "bg-red-50 border-red-200 dark:bg-red-900/20 dark:border-red-800"
                  : "bg-green-50 border-green-200 dark:bg-green-900/20 dark:border-green-800"
              }`}
            >
              <div className="flex justify-between items-center mb-2">
                <span className="text-sm font-medium text-app-text">Total Enveloppes</span>
                <span className="font-bold text-app-text">{totalEnvelopes.toFixed(2)} {symbol}</span>
              </div>
              <div className="flex justify-between items-center mb-2 text-amber-600 dark:text-amber-500/80">
                <span className="text-sm font-medium">Épargne visée</span>
                <span className="font-bold">{effectiveSavings.toFixed(2)} {symbol}</span>
              </div>
              <div className="flex justify-between items-center pt-2 border-t border-dashed border-app-border">
                <span className="text-sm font-medium text-app-text">
                  Équilibre (Reste à allouer)
                </span>
                <div className="flex items-center gap-2">
                  {isOverBudget && <AlertTriangle className="h-4 w-4 text-red-500" />}
                  <span
                    className={`font-bold text-lg ${
                      isOverBudget ? "text-red-600 dark:text-red-500" : "text-green-700 dark:text-green-500"
                    }`}
                  >
                    {remainingBudget.toFixed(2)} {symbol}
                  </span>
                </div>
              </div>
              {isOverBudget && (
                <p className="text-xs text-red-600 dark:text-red-400 mt-2">
                  Attention : Vos dépenses (Enveloppes + Épargne + Frais) dépassent vos revenus.
                </p>
              )}
            </div>
          </div>
        </section>

        {openAmount && (
          <BudgetAmountDialog
            title={CATEGORY_TITLES[openAmount.category]}
            budgetName={budgetName}
            state={axisStates[openAmount.category]}
            initialItemId={openAmount.itemId}
            onSave={(change, itemId) => handleStepChange(openAmount.category, change, itemId)}
            onClose={() => setOpenAmount(null)}
          >
            {changeToast}
          </BudgetAmountDialog>
        )}

        {!openAmount && changeToast}

        {/* ── Enveloppes ── */}
        <section>
          <div className="flex justify-between items-center mb-4">
            <h2 className="text-xl font-bold">Enveloppes</h2>
            <button
              onClick={() => openModal()}
              className="flex items-center gap-2 px-4 py-2 bg-white text-black rounded-full text-sm font-bold hover:bg-zinc-200 transition-colors"
            >
              <Plus className="h-4 w-4" /> Nouvelle
            </button>
          </div>

          {/* Permanent envelopes — drag-and-drop sortable */}
          {permanentEnvelopes.length > 0 ? (
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={handleDragEnd}
            >
              <SortableContext
                items={permanentEnvelopes.map((e) => e.id)}
                strategy={verticalListSortingStrategy}
              >
                {permanentEnvelopes.map((env) => (
                  <SortableEnvelopeRow
                    key={env.id}
                    env={env}
                    openModal={openModal}
                    handleDeleteEnvelope={handleDeleteEnvelope}
                    symbol={symbol}
                  />
                ))}
              </SortableContext>
            </DndContext>
          ) : (
            <p className="text-sm text-app-text-secondary mb-4">
              Aucune enveloppe permanente. Créez-en une ci-dessus.
            </p>
          )}

          {/* ── Temporary envelopes section ── */}
          <div className="mt-6">
            {/* Divider */}
            <div className="flex items-center gap-3 mb-4">
              <div className="h-px flex-1" style={{ background: "var(--color-temporary)" }} />
              <span
                className="flex items-center gap-1.5 text-xs font-semibold px-3 py-1 rounded-full"
                style={{
                  color: "var(--color-temporary)",
                  background: "var(--color-temporary-bg)",
                  border: "1px solid var(--color-temporary)",
                }}
              >
                <Clock className="h-3.5 w-3.5" />
                Temporaires
              </span>
              <div className="h-px flex-1" style={{ background: "var(--color-temporary)" }} />
            </div>

            {temporaryEnvelopes.length > 0 ? (
              temporaryEnvelopes.map((env) => (
                <TemporaryEnvelopeRow
                  key={env.id}
                  env={env}
                  openModal={openModal}
                  handleDeleteEnvelope={handleDeleteEnvelope}
                  symbol={symbol}
                />
              ))
            ) : (
              <p className="text-sm text-center py-4" style={{ color: "var(--color-temporary)" }}>
                Aucune enveloppe temporaire.{" "}
                <button
                  onClick={() => openModal()}
                  className="underline hover:no-underline"
                >
                  Créer une enveloppe
                </button>{" "}
                et activez le mode temporaire.
              </p>
            )}
          </div>
        </section>

      </div>

      {/* ── Modal: confirmation suppression compte ── */}
      {showDeleteAccountConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-app-bg/80 backdrop-blur-sm p-4">
          <div className="w-full max-w-md bg-app-surface border border-app-border rounded-2xl p-6 shadow-2xl">
            <h2 className="text-xl font-bold mb-2 text-red-500">Supprimer mon compte</h2>
            <p className="text-sm text-app-text-secondary mb-6">
              Cette action est <strong className="text-red-400">irréversible</strong>. Toutes vos données seront définitivement supprimées : compte Firebase, enveloppes, transactions, paramètres et activité quotidienne.
            </p>
            <p className="text-sm text-app-text-secondary mb-4">
              Pour confirmer, tapez <code className="bg-red-900/30 text-red-400 px-1.5 py-0.5 rounded text-xs font-bold">DELETE</code> ci-dessous :
            </p>
            <input
              type="text"
              value={deleteConfirmText}
              onChange={(e) => setDeleteConfirmText(e.target.value)}
              placeholder="DELETE"
              className="w-full px-3 py-2 bg-app-bg border border-app-border rounded-lg text-app-text text-sm mb-6 focus:outline-none focus:ring-2 focus:ring-red-500"
              autoFocus
            />
            <div className="flex justify-end gap-3">
              <button
                onClick={() => {
                  setShowDeleteAccountConfirm(false);
                  setDeleteConfirmText("");
                }}
                className="px-4 py-2 text-sm text-app-text-secondary hover:text-app-text transition-colors"
              >
                Annuler
              </button>
              <button
                onClick={handleDeleteAccount}
                disabled={deleteConfirmText !== "DELETE" || isDeletingAccount}
                className="px-4 py-2 bg-red-600 hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-lg font-medium text-sm transition-colors"
              >
                {isDeletingAccount ? "Suppression..." : "Supprimer définitivement"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal: create / edit envelope ── */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-app-bg/80 backdrop-blur-sm p-4 animate-in fade-in">
          <div className="w-full max-w-md bg-app-surface border border-app-border rounded-2xl p-6 shadow-2xl max-h-[90vh] overflow-y-auto">
            {/* Modal header */}
            <div className="flex items-center gap-2 mb-6">
              <h2 className="text-xl font-bold flex-1">
                {editingEnvelope ? "Modifier l'enveloppe" : "Nouvelle Enveloppe"}
              </h2>
              {editingEnvelope?.isTemporary && (
                <span
                  className="inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full"
                  style={{
                    color: "var(--color-temporary)",
                    background: "var(--color-temporary-bg)",
                    border: "1px solid var(--color-temporary)",
                  }}
                >
                  <Clock className="h-3 w-3" />
                  Temporaire
                </span>
              )}
            </div>

            {/*
             * Key forces a full remount whenever the target envelope changes,
             * so the form's internal state always starts fresh from initialValues.
             */}
            <TemporaryEnvelopeForm
              key={editingEnvelope?.id ?? "new"}
              initialValues={formInitialValues}
              budgetAvailable={budgetAvailable}
              isEditing={editingEnvelope !== null}
              onSave={handleSaveEnvelope}
              onCancel={() => setIsModalOpen(false)}
              customMonthConfig={customMonthConfig}
            />
          </div>
        </div>
      )}

      {/* ── Modal: delete envelope ── */}
      {deletingEnvelope && (
        <DeleteEnvelopeModal
          isOpen={showDeleteEnvelopeModal}
          onClose={() => {
            setShowDeleteEnvelopeModal(false);
            setDeletingEnvelope(null);
          }}
          envelope={deletingEnvelope}
          envelopes={envelopes}
          linkedTransactions={isLoadingLinkedTx ? [] : linkedTransactions}
          onMigrateToExisting={handleMigrateToExisting}
          onCreateAndMigrate={handleCreateAndMigrate}
          onDeleteAll={handleDeleteAllTransactions}
        />
      )}
    </div>
  );
}
