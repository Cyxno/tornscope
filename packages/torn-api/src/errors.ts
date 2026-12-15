/**
 * Normalized Torn API errors.
 *
 * Classification is based on Torn's documented error codes
 * (https://www.torn.com/api.html, codes 0-30):
 *   1  Key is empty                 -> fatal key error
 *   2  Incorrect key                -> fatal key error
 *   5  Too many requests            -> retryable
 *   8  IP block                     -> retryable after a long wait
 *   9  API disabled                 -> fatal
 *  10  Owner in federal jail        -> temporary fatal
 *  12  Key read error               -> fatal key error
 *  13  Key temporarily disabled     -> temporary fatal
 *  14  Daily read limit reached     -> temporary fatal (resets daily)
 *  16  Access level too low         -> fatal access error
 *  17  Backend error occurred       -> retryable
 *  18  Key paused by owner          -> temporary fatal
 *  21  Incorrect category           -> non-retryable caller bug
 */
export type TornErrorKind =
  | "key_invalid"
  | "key_paused"
  | "access_denied"
  | "rate_limited"
  | "transient"
  | "permanent"
  | "network";

/**
 * Diagnostic category of an HTTP-level failure (F-01): distinguishes auth
 * rejections (401/403), rate limiting (429), upstream 5xx, transport
 * failures, and unparseable/empty/unexpected bodies — the classes that were
 * previously indistinguishable because non-JSON bodies were discarded.
 * This is ADDITIVE diagnostics only: `kind`/`retryable` semantics are
 * unchanged from before its introduction.
 */
export type TornErrorCategory =
  | "torn_error"
  | "http_401"
  | "http_403"
  | "http_429"
  | "http_5xx"
  | "http_4xx"
  | "invalid_json"
  | "empty_body"
  | "unexpected_content_type"
  | "timeout"
  | "network_error";

/** Bounded, redacted HTTP diagnostics attached to every client error (F-01). */
export interface TornErrorDiagnostics {
  category: TornErrorCategory;
  /** HTTP status code (null for transport failures where no response exists). */
  status: number | null;
  statusText: string | null;
  contentType: string | null;
  /** Redacted, length-bounded body excerpt (null when there was no body). */
  bodyExcerpt: string | null;
  /**
   * True when the diagnosed excerpt is a prefix of the body: either the
   * raw body exceeded the read cap, or it exceeded the excerpt work bound
   * (4×512 chars pre-slice) even though the full body was read and parsed.
   */
  bodyTruncated: boolean;
  /** Per-request correlation id (one per HTTP attempt). */
  requestId: string;
  /** ISO-8601 timestamp of the failure. */
  at: string;
}

/** Category for a non-2xx HTTP status (no usable Torn error code). */
export function tornHttpErrorCategory(status: number): TornErrorCategory {
  if (status === 401) return "http_401";
  if (status === 403) return "http_403";
  if (status === 429) return "http_429";
  if (status >= 500) return "http_5xx";
  return "http_4xx";
}

const REDACTED = "«redacted»";
const MAX_BODY_EXCERPT_CHARS = 512;

/**
 * Produce a bounded, single-line, redacted excerpt of a response body for
 * logs/diagnostics (F-01). Redacts the client's own API key (when supplied),
 * `ApiKey …`/`Bearer …` credentials, `key=`/`token=` style parameters,
 * quoted secret JSON fields, and email addresses. Never throws.
 */
export function redactBodyExcerpt(
  raw: string,
  opts: { maxChars?: number; secret?: string | null } = {}
): { excerpt: string | null; truncated: boolean } {
  const maxChars = opts.maxChars ?? MAX_BODY_EXCERPT_CHARS;
  // Defensive coercion (review minor): a malformed upstream payload (e.g.
  // a numeric Torn error text) must degrade to a string excerpt, never a
  // TypeError escaping the client's error classification.
  const safeRaw = typeof raw === "string" ? raw : String(raw ?? "");
  // Bound the WORK first: the excerpt keeps only the head, so redaction
  // runs on a bounded prefix — a 200 KB body must never make a regex scan
  // quadratic (email pattern) or otherwise stall the request path.
  const workLimit = Math.max(maxChars * 4, maxChars);
  let text = safeRaw.length > workLimit ? safeRaw.slice(0, workLimit) : safeRaw;
  const preTruncated = safeRaw.length > workLimit;
  if (opts.secret && opts.secret.length >= 4) text = text.split(opts.secret).join(REDACTED);
  text = text
    .replace(/apikey\s+\S+/gi, `ApiKey ${REDACTED}`)
    .replace(/bearer\s+\S+/gi, `Bearer ${REDACTED}`)
    .replace(/("(?:api[_-]?key|apikey|key|token|secret|password|authorization)"\s*:\s*")[^"]*(")/gi, `$1${REDACTED}$2`)
    .replace(/(['"]?(?:api[_-]?key|apikey|key|token|secret|password|passwd|authorization)['"]?\s*[:=]\s*)['"][^'"]*['"]/gi, `$1${REDACTED}`)
    .replace(/((?:api[_-]?key|apikey|key|token|secret|password|passwd|authorization)\s*[:=]\s*)[^\s"',}&]+/gi, `$1${REDACTED}`)
    .replace(/\b(password|passwd|api[_-]?key|apikey|token|secret)\s+is\s+\S+/gi, `$1 is ${REDACTED}`)
    .replace(/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,64}\.[A-Za-z]{2,}/g, REDACTED)
    .replace(/\s+/g, " ")
    .trim();
  if (text.length === 0) return { excerpt: null, truncated: preTruncated };
  if (text.length > maxChars) return { excerpt: text.slice(0, maxChars), truncated: true };
  return { excerpt: text, truncated: preTruncated };
}

export class TornApiError extends Error {
  readonly kind: TornErrorKind;
  readonly tornCode: number | null;
  readonly status: number | null;
  /** True when retrying with backoff might succeed later. */
  readonly retryable: boolean;
  /** Bounded HTTP diagnostics (F-01); null when not captured. */
  readonly diagnostics: TornErrorDiagnostics | null;

  constructor(
    message: string,
    opts: {
      kind: TornErrorKind;
      tornCode?: number | null;
      status?: number | null;
      retryable?: boolean;
      diagnostics?: TornErrorDiagnostics | null;
    }
  ) {
    super(message);
    this.name = "TornApiError";
    this.kind = opts.kind;
    this.tornCode = opts.tornCode ?? null;
    this.status = opts.status ?? null;
    this.retryable = opts.retryable ?? (opts.kind === "transient" || opts.kind === "rate_limited");
    this.diagnostics = opts.diagnostics ?? null;
  }
}

export class TornNetworkError extends TornApiError {
  /** True when the request aborted on the client timeout (vs connection failure). */
  readonly timedOut: boolean;
  constructor(message: string, cause?: unknown, opts: { timedOut?: boolean; diagnostics?: TornErrorDiagnostics | null } = {}) {
    super(message, { kind: "network", retryable: true, diagnostics: opts.diagnostics });
    this.name = "TornNetworkError";
    this.timedOut = opts.timedOut ?? false;
    this.cause = cause;
  }
}

export function tornKindForCode(code: number): { kind: TornErrorKind; retryable: boolean } {
  switch (code) {
    case 1:
    case 2:
    case 12:
      return { kind: "key_invalid", retryable: false };
    case 13:
    case 14:
    case 18:
      return { kind: "key_paused", retryable: false };
    case 16:
      return { kind: "access_denied", retryable: false };
    case 5:
      return { kind: "rate_limited", retryable: true };
    case 8:
    case 17:
      return { kind: "transient", retryable: true };
    case 9:
      return { kind: "permanent", retryable: false };
    case 10:
      return { kind: "key_paused", retryable: false };
    default:
      return { kind: "permanent", retryable: false };
  }
}
