import { roundDecimalHalfUp } from "@tornscope/shared";

/**
 * AUD-49: percent renders use decimal-essential half-up rounding (the
 * shared `roundDecimalHalfUp`, which rounds the shortest decimal
 * representation) instead of binary `Number.toFixed(2)` — exact halves
 * like 1.005 / 2.675 are stored slightly below the decimal value, so
 * `toFixed` rounds them down (1.00 / 2.67) while half-up gives the
 * school-example result (1.01 / 2.68), matching the server-side
 * formatting. Input is already in percent units (e.g. 12.5 means
 * 12.5%); output is the fixed 2-decimal string WITHOUT sign or "%" —
 * callers keep their existing sign prefix and layout untouched.
 */
export function formatPercentFixed(value: number, digits: 0 | 1 | 2): string {
  return roundDecimalHalfUp(value, digits).toFixed(digits);
}

export function formatPercentFixed2(value: number): string {
  return formatPercentFixed(value, 2);
}
