"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { useAuth } from "@/context/AuthContext";
import { useBudget } from "@/context/BudgetContext";
import { useCurrencyFormatting } from "@/hooks/useCurrencyFormatting";
import { db } from "@/lib/firebase";
import {
  budgetSettingsDocRef,
  envelopesCollectionRef,
} from "@/lib/budgetService";
import { doc, getDoc, collection, getDocs } from "firebase/firestore";
import { ChevronLeft, Workflow, Loader2 } from "lucide-react";
import { Sankey, Tooltip, ResponsiveContainer, Layer } from 'recharts';
import { reportSyncIssue } from "@/lib/syncHealth";
import { resolveMonthlyIncome } from "@/lib/settingsService";
import { resolveVersionAmount } from "@/lib/budgetVersion";
import type { BudgetVersionEntry } from "@/types/settings";
import { getMonthlyIncomes } from "@/lib/monthlyIncomeService";
import { budgetMonthKeyForDate, getCustomMonthConfig } from "@/lib/budgetMonth";

interface UserSettings {
  monthlyIncome: number;
  fixedCosts: number;
  monthlySavings: number;
  isFixedIncome?: boolean;
  customMonthEnabled?: boolean;
  customMonthStartDay?: number;
  customMonthStartOverrides?: Record<string, number>;
  incomeHistory?: BudgetVersionEntry[];
  fixedCostsHistory?: BudgetVersionEntry[];
  savingsHistory?: BudgetVersionEntry[];
}

interface Envelope {
  id: string;
  name: string;
  budget: number;
  color: string;
  isTemporary?: boolean;
}

const TAILWIND_COLORS_MAP: Record<string, string> = {
  "bg-amber-500": "#f59e0b",
  "bg-blue-500": "#3b82f6",
  "bg-green-500": "#22c55e",
  "bg-red-500": "#ef4444",
  "bg-purple-500": "#a855f7",
  "bg-pink-500": "#ec4899",
  "bg-indigo-500": "#6366f1",
  "bg-teal-500": "#14b8a6",
  "bg-orange-500": "#f97316",
  "bg-cyan-500": "#06b6d4",
};

const resolveColor = (value?: string) => {
  if (!value) return "#f59e0b";
  if (value.startsWith("#")) return value;

  // Accept Tailwind class strings like "bg-amber-500", "text-blue-500", "blue-500" or "bg-amber-500/80"
  const parts = value.split(" ");
  const token =
    parts.find((part) => part.startsWith("bg-")) ||
    parts.find((part) => part.startsWith("text-")) ||
    parts.find((part) => part.startsWith("border-")) ||
    value;

  const normalized = token
    .replace("bg-", "")
    .replace("text-", "")
    .replace("border-", "")
    .split("/")[0];

  const baseClass = normalized.startsWith("bg-") ? normalized : `bg-${normalized}`;
  const base = baseClass.split("/")[0];
  return TAILWIND_COLORS_MAP[base] || "#f59e0b";
};

export default function CashFlowPage() {
  const { user } = useAuth();
  const { currentBudgetId } = useBudget();
  const { formatAmount, formatAmountNoDecimals, symbol, currency } = useCurrencyFormatting();
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [envelopes, setEnvelopes] = useState<Envelope[]>([]);
  const [monthlyIncomes, setMonthlyIncomes] = useState<Record<string, number>>({});

  useEffect(() => {
    const fetchData = async () => {
      if (!user) return;
      try {
        // Fetch Settings
        const settingsRef = budgetSettingsDocRef(user.uid, currentBudgetId);
        const settingsSnap = await getDoc(settingsRef);
        if (settingsSnap.exists()) {
          const data = settingsSnap.data() as UserSettings;
          setSettings(data);
          // If variable income, fetch per-month overrides for current month resolution.
          if (data.isFixedIncome === false) {
            try {
              const incomes = await getMonthlyIncomes(user.uid, currentBudgetId);
              setMonthlyIncomes(incomes);
            } catch (e) {
              void reportSyncIssue("Trésorerie : lecture des revenus", e, { budgetId: currentBudgetId });
            }
          }
        }

        // Fetch Envelopes
        const envCol = envelopesCollectionRef(user.uid, currentBudgetId);
        const envSnap = await getDocs(envCol);
        const envList = envSnap.docs
          .map(doc => ({ id: doc.id, ...doc.data() } as Envelope))
          .filter(env => !env.isTemporary);
        setEnvelopes(envList);

      } catch (error) {
        void reportSyncIssue("Trésorerie : chargement", error, { budgetId: currentBudgetId });
      } finally {
        setLoading(false);
      }
    };

    fetchData();
  }, [user, currentBudgetId]);

  // Clé du mois budgétaire courant (calendaire par défaut), partagée par les
  // résolutions ci-dessous.
  const currentBudgetMonth = useMemo(() => {
    if (!settings) return null;
    const now = new Date();
    const nowKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    return budgetMonthKeyForDate(nowKey, getCustomMonthConfig(settings));
  }, [settings]);

  // Resolve the effective income for the current month.
  // IMPORTANT: all hooks must be called before any conditional return
  // (Rules of Hooks). This useMemo safely handles settings === null.
  const resolvedIncome = useMemo(() => {
    if (!settings || !currentBudgetMonth) return 0;
    if (settings.isFixedIncome !== false) {
      return resolveVersionAmount(settings.incomeHistory, settings.monthlyIncome, currentBudgetMonth);
    }
    return resolveMonthlyIncome(currentBudgetMonth, monthlyIncomes, settings.monthlyIncome);
  }, [settings, monthlyIncomes, currentBudgetMonth]);

  // Charges fixes et épargne du mois courant, résolues depuis les historiques
  // datés (parité iOS) : un montant modifié « à partir d'octobre » vaut pour
  // octobre et après, pas pour les mois affichés auparavant.
  const resolvedBudgetValues = useMemo(() => {
    if (!settings || !currentBudgetMonth) return { fixedCosts: 0, monthlySavings: 0 };
    return {
      fixedCosts: resolveVersionAmount(
        settings.fixedCostsHistory,
        settings.fixedCosts,
        currentBudgetMonth,
      ),
      monthlySavings: resolveVersionAmount(
        settings.savingsHistory,
        settings.monthlySavings,
        currentBudgetMonth,
      ),
    };
  }, [settings, currentBudgetMonth]);

  // --- Sankey Data Construction ---
  // Build nodes and links together to avoid orphan nodes (nodes with zero links).
  // Orphan nodes cause d3-sankey to produce NaN positions, crashing the chart.
  //
  // Dynamic indexing: each node is only added when it has at least one link.
  // GUARD: settings is null on initial render (before Firestore data loads).
  // The Sankey is only rendered inside the !loading && settings branch, so
  // an empty data object here is safe — it won't be passed to the chart.
  const nodes: Array<{ name: string; color: string }> = [];
  const links: Array<{ source: number; target: number; value: number }> = [];
  let totalAllocated = 0;

  if (settings) {
    // Node 0: Revenu (always present — it is the source of all flows)
    let nextIndex = 0;
    const revenuIndex = nextIndex++;
    nodes.push({ name: "Revenu", color: "#10b981" }); // Emerald 500

    // Épargne — only if the user has savings
    if (resolvedBudgetValues.monthlySavings > 0) {
      const idx = nextIndex++;
      nodes.push({ name: "Épargne", color: "#3b82f6" }); // Blue 500
      links.push({ source: revenuIndex, target: idx, value: resolvedBudgetValues.monthlySavings });
    }

    // Frais Fixes — only if the user has fixed costs
    if (resolvedBudgetValues.fixedCosts > 0) {
      const idx = nextIndex++;
      nodes.push({ name: "Frais Fixes", color: "#ef4444" }); // Red 500
      links.push({ source: revenuIndex, target: idx, value: resolvedBudgetValues.fixedCosts });
    }

    // Envelopes — only those with a positive budget
    envelopes.forEach((env) => {
      if (env.budget > 0) {
        const idx = nextIndex++;
        nodes.push({ name: env.name, color: resolveColor(env.color) });
        links.push({ source: revenuIndex, target: idx, value: env.budget });
      }
    });

    // Calculate Unallocated
    totalAllocated =
      (resolvedBudgetValues.monthlySavings || 0) +
      (resolvedBudgetValues.fixedCosts || 0) +
      envelopes.reduce((acc, curr) => acc + curr.budget, 0);
    const unallocated = resolvedIncome - totalAllocated;

    if (unallocated > 0) {
      const idx = nextIndex++;
      nodes.push({ name: "Reste", color: "#71717a" }); // Zinc 500
      links.push({ source: revenuIndex, target: idx, value: unallocated });
    }
  }

  const data = { nodes, links };

  // Custom Node Component
  const MyCustomNode = ({ x, y, width, height, index, payload, containerWidth }: any) => {
      const isOut = x + width + 6 > containerWidth;
      // Define color styles based on payload color (user defined or default)
      const color = payload.color || "#8884d8";
      
      return (
        <Layer key={`CustomNode${index}`}>
          {/* Main Node Rectangle */}
          <motion.rect
            x={x} 
            y={y} 
            width={width} 
            height={height} 
            fill={color} 
            fillOpacity="1"
            rx={4}
            ry={4}
            initial={{ scaleY: 0, opacity: 0 }}
            animate={{ scaleY: 1, opacity: 1 }}
            style={{ transformOrigin: `${x + width / 2}px ${y}px` }}
            transition={{
              type: "spring",
              stiffness: 300,
              damping: 25,
              delay: (index ?? 0) * 0.1,
            }}
          />
          
          {/* External Label */}
           <text
            x={isOut ? x - 6 : x + width + 6}
            y={y + height / 2 - 6} // Adjusted for tighter grouping
            textAnchor={isOut ? 'end' : 'start'}
            alignmentBaseline="middle"
            fill={color} // Use the node color for the text as well
            fontSize="12"
            fontWeight="bold"
            style={{ textShadow: "0px 0px 10px rgba(0,0,0,0.5)" }}
          >
            {payload.name}
          </text>
           <text
            x={isOut ? x - 6 : x + width + 6}
            y={y + height / 2 + 8} // Adjusted for tighter grouping
            textAnchor={isOut ? 'end' : 'start'}
            alignmentBaseline="middle"
            fill="#a1a1aa" // zinc-400
            fontSize="10"
          >
            {formatAmountNoDecimals(Number(payload.value || 0))}
          </text>
        </Layer>
      );
    };

  const MyCustomLink = (props: any) => {
    const {
      sourceX,
      sourceY,
      targetX,
      targetY,
      sourceControlX,
      targetControlX,
      linkWidth,
      index,
      payload
    } = props;

    const strokeColor = payload?.target?.color || payload?.target?.payload?.color || "#3f3f46";
    const d = `M${sourceX},${sourceY} C${sourceControlX},${sourceY} ${targetControlX},${targetY} ${targetX},${targetY}`;

    return (
      <motion.path
        d={d}
        stroke={strokeColor}
        strokeOpacity={0.35}
        strokeWidth={Math.max(1, linkWidth)}
        fill="none"
        initial={{ pathLength: 0 }}
        animate={{ pathLength: 1 }}
        transition={{
          duration: 0.9,
          delay: (index ?? 0) * 0.12,
          ease: "easeInOut",
        }}
      />
    );
  };

  // Helper pour l'affichage conditionnel (0 si données non chargées)
  const displayIncome = settings ? resolvedIncome : 0;
  const displayAllocated = settings ? totalAllocated : 0;

  return (
    <div className="min-h-screen bg-app-bg text-app-text p-4 pb-20">
      <header className="flex items-center gap-4 mb-4">
        <button
          onClick={() => router.back()}
          className="p-2 rounded-full bg-app-surface border border-app-border hover:bg-app-surface transition-colors"
        >
          <ChevronLeft className="w-5 h-5" />
        </button>
        <h1 className="text-2xl font-bold flex items-center gap-2">
            <Workflow className="text-emerald-500" />
            Cash Flow
        </h1>
      </header>

      {loading ? (
        <div className="flex h-[60vh] items-center justify-center text-amber-500">
          <Loader2 className="animate-spin h-8 w-8" />
        </div>
      ) : !settings ? (
        <div className="flex h-[60vh] items-center justify-center">
          <div className="text-center">
            <p className="mb-4 text-app-text-secondary">Veuillez configurer vos paramètres (Revenu, Frais fixes) pour voir le diagramme.</p>
            <button onClick={() => router.push('/settings')} className="text-amber-500 underline">Aller aux paramètres</button>
          </div>
        </div>
      ) : (
        <>
          <div className="bg-app-surface/40 border border-app-border rounded-3xl p-2 sm:p-6 h-[75vh] w-full overflow-hidden flex flex-col">
             {resolvedIncome > 0 ? (
                 <ResponsiveContainer width="100%" height="100%">
                    <Sankey
                        data={data}
                        node={<MyCustomNode />}
                        nodePadding={20}
                      link={<MyCustomLink />}
                        margin={{
                            left: 20,
                            right: 120,
                            top: 20,
                            bottom: 20,
                        }}
                    >
                        <Tooltip
                            contentStyle={{ backgroundColor: '#18181b', borderColor: '#3f3f46', borderRadius: '12px', color: '#fff' }}
                            itemStyle={{ color: '#fff' }}
                            formatter={(value: any, name: any, props: any) => {
                                 if (props && props.payload && props.payload.target && props.payload.source) {
                                     return [formatAmount(Number(value || 0)), `${props.payload.source.name} → ${props.payload.target.name}`];
                                 }
                                 return [formatAmount(Number(value || 0)), name];
                            }}
                        />
                    </Sankey>
                 </ResponsiveContainer>
             ) : (
                 <div className="flex h-full items-center justify-center text-app-text-secondary">
                     Aucun revenu configuré.
                 </div>
             )}
          </div>

          {/* Legend / Summary */}
          <motion.div
            className="mt-8 grid grid-cols-2 gap-4 text-center"
            initial="hidden"
            animate="visible"
            variants={{ visible: { transition: { staggerChildren: 0.1 } } }}
          >
                <motion.div
                  className="bg-app-surface/50 p-4 rounded-2xl border border-app-border"
                  variants={{
                    hidden: { opacity: 0, y: 20 },
                    visible: {
                      opacity: 1,
                      y: 0,
                      transition: { type: "spring", stiffness: 280, damping: 22 },
                    },
                  }}
                >
                    <span className="block text-app-text-secondary text-xs uppercase mb-1">Revenu Total</span>
                    <span className="text-2xl font-bold text-emerald-400">{formatAmount(displayIncome)}</span>
                </motion.div>
                <motion.div
                  className="bg-app-surface/50 p-4 rounded-2xl border border-app-border"
                  variants={{
                    hidden: { opacity: 0, y: 20 },
                    visible: {
                      opacity: 1,
                      y: 0,
                      transition: { type: "spring", stiffness: 280, damping: 22 },
                    },
                  }}
                >
                    <span className="block text-app-text-secondary text-xs uppercase mb-1">Total Alloué</span>
                    <span className="text-2xl font-bold text-amber-500">{formatAmount(displayAllocated)}</span>
                </motion.div>
          </motion.div>
        </>
      )}
    </div>
  );
}
