/** Format an amount of Torn dollars compactly, e.g. $12.4m / $1.25b.
 *  Nonzero amounts under a dollar show cents — "$0" for a nonzero value
 *  would read as an actual zero (product-finish audit PF-018). */
export function formatMoneyCompact(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  if (abs >= 1e12) return `${sign}$${(abs / 1e12).toFixed(2)}t`;
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}b`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}m`;
  if (abs >= 1e4) return `${sign}$${(abs / 1e3).toFixed(1)}k`;
  if (abs >= 1 || Math.round(abs * 100) === 0) {
    return `${sign}$${abs.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  }
  return `${sign}$${abs.toFixed(2)}`;
}

/** Full money formatting, e.g. $1,234,567. */
export function formatMoneyFull(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  const sign = value < 0 ? "-" : "";
  return `${sign}$${Math.abs(value).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

export function formatSignedMoney(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  const prefix = value > 0 ? "+" : "";
  return `${prefix}${formatMoneyFull(value)}`;
}

/** Signed compact money, e.g. +$12.4m / -$532.1k — for KPI hero cells. */
export function formatSignedMoneyCompact(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  const prefix = value > 0 ? "+" : "";
  return `${prefix}${formatMoneyCompact(value)}`;
}

/**
 * Compact number WITHOUT a currency symbol — battlestats, energy, happy,
 * counts. Torn units are unit-less numbers; a "$" on battlestats or energy
 * is wrong currency semantics (RC unit audit, roadmap #9).
 */
export function formatNumberCompact(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  if (abs >= 1e12) return `${sign}${(abs / 1e12).toFixed(2)}t`;
  if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)}b`;
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2)}m`;
  if (abs >= 1e4) return `${sign}${(abs / 1e3).toFixed(1)}k`;
  return `${sign}${abs.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

/** Signed compact number, e.g. +12.4m / -532.1k — non-money KPI cells. */
export function formatSignedNumberCompact(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  const prefix = value > 0 ? "+" : "";
  return `${prefix}${formatNumberCompact(value)}`;
}

/**
 * European/Dutch date formatting for ALL user-facing dates. Internal
 * timestamps stay unix seconds / ISO; only rendering is formatted here so
 * every page shows the same style.
 */

/** DD-MM-YYYY (UTC — internal data semantics are UTC), e.g. 06-09-2026. */
export function formatDate(ts: number | null | undefined): string {
  if (!ts) return "—";
  const d = new Date(ts * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getUTCDate())}-${p(d.getUTCMonth() + 1)}-${d.getUTCFullYear()}`;
}

/** DD-MM-YYYY HH:mm (UTC), e.g. 06-09-2026 14:35. */
export function formatDateTime(ts: number | null | undefined): string {
  if (!ts) return "—";
  const d = new Date(ts * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${formatDate(ts)} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "—";
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  if (h === 0) return `${m}m`;
  return `${h}h ${m}m`;
}

/**
 * Zero-vs-unknown semantics for KPI display.
 *
 * $0 is only shown when the value is a CONFIRMED zero (availability "ok" or
 * absent). Otherwise:
 *   "Importing"  — the historical backfill is still running
 *   "Incomplete" — parser coverage insufficient; the number may change
 *   "—"          — not computable from the collected data
 */
export function formatKpiValue(
  kpi: { value: number | null; availability?: "ok" | "unavailable" | "importing" | "incomplete" },
  format: (value: number | null | undefined) => string = formatMoneyCompact
): string {
  if (kpi.availability === "importing") return "Importing";
  if (kpi.availability === "incomplete" && kpi.value === null) return "Incomplete";
  if (kpi.value === null || kpi.availability === "unavailable") return "—";
  return format(kpi.value);
}

/**
 * Decimal-essential round-half-up (AUD-49/C-17): rounds the SHORTEST DECIMAL
 * representation of `value` (what `Number.prototype.toString` prints — the
 * decimal a human meant), half away from zero ("schoolvoorbeeld": 2.5 → 3,
 * 1.005 → 1.01, 2.675 → 2.68). Binary `Math.round(v * 10^n) / 10^n` and
 * `toFixed` instead round the exact binary value (1.005 is stored as
 * 1.00499999… → 1.00), so exact-half cases depended on representation noise.
 * Exposed for percent/decimal call sites that must agree across surfaces.
 */
export function roundDecimalHalfUp(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return value;
  const sign = value < 0 ? "-" : "";
  const raw = Math.abs(value).toString();
  // Normalize (possibly exponent) decimal text into integer/fraction digits.
  const [mantissaPart, expText] = raw.split("e");
  const mantissa = mantissaPart ?? "0";
  const exp = expText === undefined ? 0 : Number(expText);
  const dot = mantissa.indexOf(".");
  const intDigits = dot === -1 ? mantissa : mantissa.slice(0, dot);
  const fracDigits = dot === -1 ? "" : mantissa.slice(dot + 1);
  // NOTE: leading zeros are KEPT — pointPos indexes into this exact string.
  let digits = `${intDigits}${fracDigits}`;
  let pointPos = intDigits.length + exp; // digits before the decimal point
  if (pointPos < 1) {
    digits = `${"0".repeat(1 - pointPos)}${digits}`;
    pointPos = 1;
  } else if (pointPos > digits.length) {
    digits = `${digits}${"0".repeat(pointPos - digits.length)}`;
  }
  const keepFrac = Math.max(0, decimals);
  const keepLen = pointPos + keepFrac;
  let kept = digits.slice(0, keepLen).padEnd(keepLen, "0");
  const roundUp = (digits[keepLen] ?? "0") >= "5";
  if (roundUp) {
    // Schoolbook carry propagation over the kept digit string.
    const arr = kept.split("");
    let i = arr.length - 1;
    while (i >= 0 && arr[i] === "9") {
      arr[i] = "0";
      i -= 1;
    }
    if (i < 0) {
      arr.unshift("1");
      pointPos += 1;
    } else {
      arr[i] = String(Number(arr[i]) + 1);
    }
    kept = arr.join("");
  }
  const intPart = kept.slice(0, pointPos) || "0";
  const fracPart = kept.slice(pointPos);
  return Number(fracPart ? `${sign}${intPart}.${fracPart}` : `${sign}${intPart}`);
}

/**
 * Domain-appropriate decimal formatting for fractional game stats (respect,
 * averages): rounds to 2 decimals and strips floating-point artifacts, e.g.
 * 36.60000000000001 → "36.6". Rounding is decimal-essential half-up
 * (AUD-49) — see `roundDecimalHalfUp`.
 */
export function formatDecimal(value: number | null | undefined, maxDecimals = 2): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  const rounded = roundDecimalHalfUp(value, maxDecimals);
  return rounded.toLocaleString("en-US", { maximumFractionDigits: maxDecimals });
}
