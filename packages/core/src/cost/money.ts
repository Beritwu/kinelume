// FP31 cost governance — Money value type and integer helpers.
//
// ACR-FACTORY-FP31-001 §6.2: Money { currency: ISO-4217 code, micros: integer }.
// No floating-point amounts; no automatic FX in v1; budgets are per currency.
// Every amount in the accounting tables is an integer micros value in exactly
// one currency; comparisons and sums below never convert currency.
import { MoneyValidationError } from "./errors.js";

/** The frozen money value: an ISO-4217 code plus a non-negative integer micros. */
export interface Money {
  readonly currency: string;
  readonly micros: number;
}

/** ISO-4217 alpha-3 shape (the v1 check; the full code list is not embedded). */
export const ISO_4217_PATTERN = /^[A-Z]{3}$/;

/** True when `value` is `{ currency: [A-Z]{3}, micros: safe integer >= 0 }`. */
export function isMoney(value: unknown): value is Money {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as { currency?: unknown; micros?: unknown };
  return (
    typeof candidate.currency === "string" &&
    ISO_4217_PATTERN.test(candidate.currency) &&
    typeof candidate.micros === "number" &&
    Number.isSafeInteger(candidate.micros) &&
    candidate.micros >= 0
  );
}

/** Throws {@link MoneyValidationError} unless `value` is a valid Money. */
export function assertMoney(value: unknown, label: string): asserts value is Money {
  if (typeof value !== "object" || value === null) {
    throw new MoneyValidationError(
      `${label} must be an object with currency and micros, got ${JSON.stringify(value)}.`,
    );
  }
  const candidate = value as { currency?: unknown; micros?: unknown };
  if (typeof candidate.currency !== "string" || !ISO_4217_PATTERN.test(candidate.currency)) {
    throw new MoneyValidationError(
      `${label}.currency must be an ISO-4217 alpha-3 code (three uppercase letters), got ${JSON.stringify(candidate.currency)}.`,
    );
  }
  if (
    typeof candidate.micros !== "number" ||
    !Number.isSafeInteger(candidate.micros) ||
    candidate.micros < 0
  ) {
    throw new MoneyValidationError(
      `${label}.micros must be a safe integer >= 0 (no floating-point amounts), got ${JSON.stringify(candidate.micros)}.`,
    );
  }
}

/**
 * Adds two Money values of the same currency, staying in integer micros. A
 * currency mismatch is a caller error, not a conversion: v1 performs no FX.
 */
export function addMoney(left: Money, right: Money, label: string): Money {
  if (left.currency !== right.currency) {
    throw new MoneyValidationError(
      `${label}: cannot add ${left.currency} and ${right.currency} amounts; v1 performs no currency conversion.`,
    );
  }
  const total = left.micros + right.micros;
  if (!Number.isSafeInteger(total)) {
    throw new MoneyValidationError(`${label}: money sum exceeds the safe integer range.`);
  }
  return { currency: left.currency, micros: total };
}

/** Subtracts Money of the same currency; the result may be negative (overrun). */
export function subtractMoney(left: Money, right: Money, label: string): Money {
  if (left.currency !== right.currency) {
    throw new MoneyValidationError(
      `${label}: cannot subtract ${left.currency} and ${right.currency} amounts; v1 performs no currency conversion.`,
    );
  }
  const difference = left.micros - right.micros;
  if (!Number.isSafeInteger(difference)) {
    throw new MoneyValidationError(`${label}: money difference exceeds the safe integer range.`);
  }
  return { currency: left.currency, micros: difference };
}

/**
 * Renders Money for operator display only (`CODE whole.frac`), using integer
 * string math so no floating-point value is introduced anywhere.
 */
export function formatMoney(money: Money): string {
  const whole = Math.trunc(money.micros / 1_000_000);
  const fraction = String(money.micros % 1_000_000).padStart(6, "0");
  return `${money.currency} ${whole}.${fraction}`;
}
