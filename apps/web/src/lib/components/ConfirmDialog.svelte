<script lang="ts">
  import type { Snippet } from "svelte";

  /**
   * Confirm dialog (v0.3): the one destructive-confirmation surface, on the
   * native <dialog> element (built-in focus trap, Esc-to-cancel, backdrop).
   * Replaces native confirm() calls (goals delete, sync backfill restart,
   * alert-channel delete). Bind `open`; `onconfirm` runs the action —
   * callers keep their own busy/error handling.
   */
  let {
    open = $bindable(false),
    title,
    body,
    confirmLabel = "Delete",
    danger = true,
    onconfirm,
  }: {
    open?: boolean;
    title: string;
    body?: Snippet | string;
    confirmLabel?: string;
    danger?: boolean;
    onconfirm: () => void;
  } = $props();

  let dialog: HTMLDialogElement | undefined = $state();

  $effect(() => {
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  });

  function cancel() {
    open = false;
  }

  function confirm() {
    open = false;
    onconfirm();
  }
</script>

<dialog
  bind:this={dialog}
  oncancel={cancel}
  onclick={(e) => {
    if (e.target === dialog) cancel();
  }}
  class="m-auto w-[min(92vw,28rem)] rounded-card border border-border bg-surface p-0 text-fg shadow-pop backdrop:bg-black/60"
  aria-labelledby="confirm-dialog-title"
>
  <div class="p-5">
    <h2 id="confirm-dialog-title" class="text-[15px] font-semibold text-fg">{title}</h2>
    {#if body}
      <div class="mt-2 text-[13px] leading-relaxed text-fg-muted">
        {#if typeof body === "string"}{body}{:else}{@render body()}{/if}
      </div>
    {/if}
    <div class="mt-4 flex flex-wrap items-center justify-end gap-2">
      <button type="button" class="btn" onclick={cancel}>Cancel</button>
      <button type="button" class="btn {danger ? 'btn-danger' : 'btn-primary'}" onclick={confirm}>{confirmLabel}</button>
    </div>
  </div>
</dialog>
