/**
 * Generic field-error a11y pattern (AUD-51 / G-4).
 *
 * Field errors were plain text: never coupled to their input via
 * aria-invalid/aria-describedby, and focus never moved to the first
 * invalid field, so keyboard/AT users got no association and no cue.
 * The welcome flow already exemplifies the target pattern (aria-invalid
 * + describedby + role="alert" error text); these helpers make it the
 * reusable generic instead of per-form improvisation:
 *
 *   <input {...fieldErrorProps(!!error, "my-field-error")} />
 *   {#if error}<p id="my-field-error" role="alert">{error}</p>{/if}
 *   // on failed submit: focusFirstInvalidField(formEl) moves focus to
 *   // the first [aria-invalid="true"] control.
 *
 * Spreading `undefined` values keeps valid fields free of the attributes
 * (Svelte omits undefined aria-* bindings). Runes-free so the root vitest
 * suite can test it with a minimal fake root (no DOM harness available).
 */
export function fieldErrorProps(
  hasError: boolean,
  errorId: string,
): { "aria-invalid": true | undefined; "aria-describedby": string | undefined } {
  return hasError
    ? { "aria-invalid": true, "aria-describedby": errorId }
    : { "aria-invalid": undefined, "aria-describedby": undefined };
}

/** Move focus to the first invalid field under `root`; false when none.
 *  One call per failed submit — focus lands on the earliest problem in
 *  reading order instead of stranding the user on the submit button. */
export function focusFirstInvalidField(root: ParentNode): boolean {
  const field = root.querySelector<HTMLElement>('[aria-invalid="true"]');
  if (!field) return false;
  field.focus();
  return true;
}
