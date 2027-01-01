export interface MaskAmountOptions {
  amount: number;
  currency: string;
  locale?: string | string[];
  anonymousMode?: boolean;
  mask?: string;
  currencyDisplay?: Intl.NumberFormatOptions["currencyDisplay"];
  /** `2 450 €` plutôt que `2 450,00 €` quand le montant est entier. */
  hideZeroDecimals?: boolean;
}

const DEFAULT_MASK = "••••";

function createCurrencyFormatter({
  currency,
  locale,
  currencyDisplay,
  wholeUnits,
}: Pick<MaskAmountOptions, "currency" | "locale" | "currencyDisplay"> & { wholeUnits: boolean }) {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    ...(currencyDisplay ? { currencyDisplay } : {}),
    ...(wholeUnits ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {}),
  });
}

/**
 * Formats a real currency amount or returns a masked display string.
 *
 * When anonymous mode is enabled, numeric parts collapse to a single mask token
 * while currency tokens and locale-specific spacing remain unchanged.
 */
export function maskAmount({
  amount,
  currency,
  locale,
  anonymousMode = false,
  mask = DEFAULT_MASK,
  currencyDisplay,
  hideZeroDecimals = false,
}: MaskAmountOptions): string {
  const formatter = createCurrencyFormatter({
    currency,
    locale,
    currencyDisplay,
    wholeUnits: hideZeroDecimals && Number.isInteger(amount),
  });

  if (!anonymousMode) {
    return formatter.format(amount);
  }

  let insertedMask = false;
  const masked = formatter
    .formatToParts(amount)
    .map((part) => {
      if (
        part.type === "currency" ||
        part.type === "literal" ||
        part.type === "minusSign" ||
        part.type === "plusSign"
      ) {
        return part.value;
      }

      if (!insertedMask) {
        insertedMask = true;
        return mask;
      }

      return "";
    })
    .join("");

  return insertedMask ? masked : formatter.format(amount);
}
