const DAY_MS = 86_400_000;
const MAX_VALIDITY_DAYS = 180;
const mexicoDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Mexico_City", year: "numeric", month: "2-digit", day: "2-digit" });

export class QuoteValidityError extends Error {}

export function parseQuoteDate(value: unknown): Date | undefined {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000-")) return undefined;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : undefined;
}

export function parseRequestedQuoteValidity(validUntil: unknown, validityDays: unknown): {
  validUntil?: Date; validityDays?: number; error?: string;
} {
  if (validUntil !== undefined) {
    const date = parseQuoteDate(validUntil);
    return date ? { validUntil: date } : { error: "Selecciona una fecha de vigencia válida (AAAA-MM-DD)." };
  }
  if (validityDays === undefined) return {};
  const days = typeof validityDays === "number" || typeof validityDays === "string" ? Number(validityDays) : NaN;
  return Number.isInteger(days) && days >= 1 && days <= MAX_VALIDITY_DAYS
    ? { validityDays: days } : { error: "validityDays must be an integer between 1 and 180." };
}

interface ValidityDates {
  captureMethod: string;
  originalQuoteDate: Date | null;
}

interface SavedValidity extends ValidityDates {
  validUntil: Date;
  validityDays: number;
}

function mexicoToday(now: Date): Date {
  const parts = mexicoDate.formatToParts(now);
  return parseQuoteDate(["year", "month", "day"].map(type => parts.find(part => part.type === type)?.value).join("-"))!;
}

export function assertQuoteNotExpired(quote: Pick<SavedValidity, "captureMethod" | "validUntil">, now = new Date()): void {
  if (quote.captureMethod !== "EXCEL_IMPORT" && quote.validUntil < mexicoToday(now)) {
    throw new QuoteValidityError("La cotización está vencida. Selecciona una nueva fecha de vigencia antes de generarla.");
  }
}

export function resolveQuoteValidity(
  input: ValidityDates & { exchangeRateDate: Date; validUntil?: Date; validityDays?: number },
  options: { existing?: SavedValidity | null; submitting?: boolean; now?: Date } = {},
): Pick<SavedValidity, "validUntil" | "validityDays"> {
  const { existing, submitting, now = new Date() } = options;
  const imported = input.captureMethod === "EXCEL_IMPORT";
  const sameBasis = existing && input.captureMethod === existing.captureMethod
    && (!imported || input.originalQuoteDate?.getTime() === existing.originalQuoteDate?.getTime());
  const unchanged = sameBasis && (input.validUntil
    ? input.validUntil.getTime() === existing.validUntil.getTime()
    : input.validityDays === undefined || input.validityDays === existing.validityDays);

  let result: Pick<SavedValidity, "validUntil" | "validityDays">;
  if (unchanged) {
    result = { validUntil: existing.validUntil, validityDays: existing.validityDays };
  } else if (input.validUntil) {
    const start = imported ? input.originalQuoteDate : mexicoToday(now);
    if (!start) throw new QuoteValidityError("Indica la fecha original de la cotización importada.");
    const days = (input.validUntil.getTime() - start.getTime()) / DAY_MS;
    if (!Number.isInteger(days) || days < 0 || days > MAX_VALIDITY_DAYS) {
      throw new QuoteValidityError(imported
        ? "La vigencia debe estar entre la fecha original de la cotización y 180 días después."
        : "La vigencia debe estar entre hoy y 180 días después.");
    }
    result = { validUntil: input.validUntil, validityDays: days };
  } else if (input.validityDays !== undefined) {
    // Legacy clients calculate validity from the exchange-rate date.
    const validUntil = new Date(input.exchangeRateDate);
    validUntil.setUTCHours(0, 0, 0, 0);
    validUntil.setUTCDate(validUntil.getUTCDate() + input.validityDays);
    result = { validUntil, validityDays: input.validityDays };
  } else if (existing) {
    result = { validUntil: existing.validUntil, validityDays: existing.validityDays };
  } else {
    throw new QuoteValidityError("Selecciona la fecha de vigencia.");
  }

  if (submitting) assertQuoteNotExpired({ ...result, captureMethod: input.captureMethod }, now);
  return result;
}
