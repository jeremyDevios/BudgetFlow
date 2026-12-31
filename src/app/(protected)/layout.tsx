"use client";

import { useAuth } from "@/context/AuthContext";
import { AnonymousModeProvider } from "@/context/AnonymousModeContext";
import { BudgetProvider } from "@/context/BudgetContext";
import { CurrencyProvider } from "@/context/CurrencyContext";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { Loader2 } from "lucide-react";
import SyncStatusBanner from "@/components/SyncStatusBanner";

import { db, enableOfflinePersistence } from "@/lib/firebase";
import { doc, getDoc, setDoc } from "firebase/firestore";
import { usePathname } from "next/navigation";
import { logger } from "@/lib/logger";
import { reportSyncIssue } from "@/lib/syncHealth";

export default function ProtectedLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { user, loading } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  // Activer la persistance offline Firestore au montage
  useEffect(() => {
    enableOfflinePersistence();
  }, []);

  useEffect(() => {
    const checkOnboarding = async () => {
      if (user) {
        // Vérifier si l'utilisateur a déjà fait l'onboarding
        try {
          const settingsRef = doc(db, "users", user.uid, "settings", "general");
          const settingsSnap = await getDoc(settingsRef);

          if (settingsSnap.exists() && settingsSnap.data().isOnboarded) {
            // Si déjà onboardé et tente d'aller sur /onboarding -> redir vers dashboard
            if (pathname === "/onboarding") {
               router.push("/dashboard");
            }
          } else {
            // Si PAS onboardé -> redir vers onboarding (sauf si déjà dessus).
            // Un document absent du cache hors ligne ne prouve rien : refaire
            // l'onboarding écraserait un compte existant.
            const isConfirmed = settingsSnap.exists() || !settingsSnap.metadata.fromCache;
            if (pathname !== "/onboarding" && isConfirmed) {
              router.push("/onboarding");
            }
          }
        } catch (error) {
          void reportSyncIssue("Vérification du compte", error);
        }

        try {
          const offsetDate = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000);
          const todayString = offsetDate.toISOString().split("T")[0];
          const activityKey = `activity_written_${user.uid}_${todayString}`;

          if (!sessionStorage.getItem(activityKey)) {
            const dailyActivityRef = doc(
              db,
              "users",
              user.uid,
              "dailyActivity",
              todayString
            );

            void setDoc(
              dailyActivityRef,
              { loggedIn: true, date: todayString },
              { merge: true }
            )
              .then(() => {
                sessionStorage.setItem(activityKey, "true");
              })
              .catch((error) =>
                reportSyncIssue("Activité quotidienne", error, { background: true })
              );
          }
        } catch (error) {
          logger.warn("Daily activity tracking skipped");
        }
      }
    };

    if (!loading) {
        if (!user) {
            router.push("/login");
        } else {
            checkOnboarding();
        }
    }
  }, [user, loading, router, pathname]);

  if (loading) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-app-bg text-app-text">
        <Loader2 className="h-8 w-8 animate-spin text-amber-500" />
      </div>
    );
  }

  if (!user) {
    return null;
  }

  return (
    <CurrencyProvider>
      <AnonymousModeProvider>
        <BudgetProvider>
          <SyncStatusBanner />
          {children}
        </BudgetProvider>
      </AnonymousModeProvider>
    </CurrencyProvider>
  );
}
