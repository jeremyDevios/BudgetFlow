import { BasePage } from "./base-page";
import { expect, type Locator } from "@playwright/test";

/**
 * Page des paramètres (/settings)
 */
export class SettingsPage extends BasePage {
  readonly heading = this.page.getByRole("heading", { name: /Paramètres|Settings/i });

  // Sections
  readonly profileSection = this.page.getByText(/Profil/i);
  readonly appearanceSection = this.page.getByText(/Apparence/i);
  readonly currencySection = this.page.getByText(/Monnaie|Devise/i);
  readonly privacySection = this.page.getByText(/Confidentialité|Privacy/i);
  readonly budgetSection = this.page.getByText(/Budget Global/i);
  readonly envelopesSection = this.page.getByText(/Enveloppes/i);
  readonly notificationsSection = this.page.getByText(/Notifications/i);

  // Budget Global
  readonly incomeRow = this.page.getByRole("button", { name: /^Salaire/ });
  readonly fixedCostsRow = this.page.getByRole("button", { name: /^Charges fixes/ });
  readonly savingsRow = this.page.getByRole("button", { name: /^Épargne/ });
  readonly currencySelect = this.page.getByRole("combobox").first();
  readonly balanceIndicator = this.page.getByText(/Disponible pour les enveloppes/i);

  // Type de revenu
  readonly incomeTypeToggle = this.page.getByRole("switch", { name: "Type de revenu" });
  readonly incomeTypeValue = this.page.getByText(/Fixe|Variable/).first();

  // Budget détaillé
  readonly fixedCostsDetailButton = this.page.getByRole("button", { name: "Détails des frais fixes" });
  readonly savingsDetailButton = this.page.getByRole("button", { name: "Détails de l'épargne souhaitée" });

  // Confidentialité
  readonly anonymousToggle = this.page.getByRole("switch", { name: "Mode anonyme" });

  // Mois budgétaire personnalisé
  readonly customMonthSection = this.page.getByText(/Mois budgétaire/i);
  readonly customMonthToggle = this.page.getByRole("switch", {
    name: "Mois budgétaire personnalisé",
  });
  readonly customMonthStartDaySelect = this.page.getByLabel("Jour de paie");

  // Enveloppes
  readonly newEnvelopeButton = this.page.getByRole("button", {
    name: /Nouvelle|Créer une enveloppe/i,
  });

  // Notifications
  readonly notificationButton = this.page.getByRole("button", { name: /Activer|Notifications/i });

  // Compte
  readonly deleteAccountButton = this.page.getByRole("button", { name: /Supprimer/i });

  // En-tête de l'utilisateur
  readonly userEmail = this.page.locator("text=@");

  async goto(): Promise<void> {
    await this.page.goto("/settings");
    await this.waitForDataLoaded(2_000);
    // Fermer les popups éventuelles
    await this.page.keyboard.press("Escape");
    await this.page.waitForTimeout(300);
  }

  async expectSettingsVisible(): Promise<void> {
    await expect(this.heading).toBeVisible({ timeout: 10_000 });
  }

  async expectAllSectionsVisible(): Promise<void> {
    await expect(this.profileSection.first()).toBeVisible();
    await expect(this.appearanceSection.first()).toBeVisible();
    await expect(this.budgetSection.first()).toBeVisible();
    await expect(this.envelopesSection.first()).toBeVisible();
  }

  /** Ouvre la fiche d'un montant et l'enregistre à partir du mois en cours. */
  private async changeAmount(row: Locator, value: string): Promise<void> {
    await row.click();
    const dialog = this.page.getByRole("dialog");
    await dialog.getByLabel("Nouveau montant par mois").fill(value);
    await dialog.getByRole("button", { name: /^Appliquer dès/ }).click();
    await expect(this.page.getByText("Changement enregistré")).toBeVisible();
    await dialog.getByRole("button", { name: "Fermer" }).click();
  }

  async updateIncome(value: string): Promise<void> {
    await this.changeAmount(this.incomeRow, value);
  }

  async updateCurrency(code: string): Promise<void> {
    if ((await this.currencySelect.count()) > 0) {
      await this.currencySelect.selectOption(code);
      await this.page.waitForTimeout(500);
    }
  }

  async toggleAnonymousMode(): Promise<void> {
    if ((await this.anonymousToggle.count()) > 0) {
      await this.anonymousToggle.click();
      await this.page.waitForTimeout(300);
    }
  }

  async clickNewEnvelope(): Promise<void> {
    await this.newEnvelopeButton.click();
  }

  async toggleIncomeType(): Promise<void> {
    // Une boîte de dialogue de confirmation peut apparaître lors du basculement
    // entre Fixe et Variable. On l'accepte automatiquement.
    const dialogPromise = this.page
      .waitForEvent("dialog", { timeout: 2_000 })
      .then((d) => d.accept())
      .catch(() => {}); // pas de dialogue → OK
    await this.incomeTypeToggle.click();
    await dialogPromise;
    await this.page.waitForTimeout(800);
  }

  async getIncomeTypeText(): Promise<string> {
    // Re-query DOM après basculement — le texte Fixe/Variable est dans un <span>
    const label = this.page.getByText(/^(Fixe|Variable)$/).first();
    if ((await label.count()) > 0) {
      return (await label.textContent()) || "";
    }
    return (await this.incomeTypeValue.textContent()) || "";
  }

  async toggleDetailedBudget(category: "fixedCosts" | "savings"): Promise<void> {
    const btn = category === "fixedCosts" ? this.fixedCostsDetailButton : this.savingsDetailButton;
    await btn.click();
    await this.page.waitForTimeout(500);
  }

  async updateFixedCosts(value: string): Promise<void> {
    await this.changeAmount(this.fixedCostsRow, value);
  }

  async updateSavings(value: string): Promise<void> {
    await this.changeAmount(this.savingsRow, value);
  }

  async expectUserEmailVisible(): Promise<void> {
    await expect(this.userEmail.first()).toBeVisible({ timeout: 5_000 });
  }
}
