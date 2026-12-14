/**
 * Shared env-int clamp (AUD-41/A6): api and worker env modules each carried
 * a byte-identical copy (`clampInt` / `clampNumber`). One implementation:
 * unparseable input falls back, finite input is rounded and clamped.
 */
export function clampIntEnv(raw: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}
