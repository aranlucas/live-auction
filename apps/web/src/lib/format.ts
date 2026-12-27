import { decodeJwt } from "jose";
import { z } from "zod";

const identitySchema = z.object({ sub: z.string().optional() });

/** Number of decimal places in a currency's major unit (2 for USD, 0 for JPY). */
export function currencyDecimals(code: string): number {
  const { maximumFractionDigits } = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: code,
  }).resolvedOptions();

  return maximumFractionDigits ?? 2;
}

/** Formats whole minor currency units, using the currency's own number of decimals. */
export function currency(minorUnits: number | null, code = "USD"): string {
  if (minorUnits === null) {
    return "—";
  }

  const decimals = currencyDecimals(code);
  const scale = 10 ** decimals;

  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: code,
    maximumFractionDigits: minorUnits % scale === 0 ? 0 : decimals,
  }).format(minorUnits / scale);
}

export function tokenSubject(token: string): string {
  if (!token) {
    return "Token needed";
  }

  try {
    return identitySchema.parse(decodeJwt(token)).sub ?? "Authenticated";
  } catch {
    return "Invalid token";
  }
}

const timeFormatter = new Intl.DateTimeFormat("en-US", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

export function compactTime(timestamp: number): string {
  return timeFormatter.format(timestamp);
}
