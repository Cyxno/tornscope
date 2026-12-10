<script lang="ts">
  import type { Snippet } from "svelte";
  import Icon from "./Icon.svelte";

  /**
   * Notice banner (v0.3): the one tone banner. Replaces the five hand-rolled
   * variants (layout demo/API banners, settings message, sync/goals/alerts
   * banners). Tones map to the existing semantic tints; errors announce via
   * role="alert", everything else role="status". `action` renders the
   * standard small button slot; `onDismiss` adds a close button.
   */
  let {
    tone = "info",
    children,
    action,
    onDismiss,
    class: cls = "",
  }: {
    tone?: "info" | "success" | "warning" | "error";
    children?: Snippet;
    action?: Snippet;
    onDismiss?: () => void;
    class?: string;
  } = $props();

  const toneClass = {
    info: "border-accent/30 bg-accent/[0.06] text-fg-muted",
    success: "border-positive/30 bg-positive/[0.06] text-fg-muted",
    warning: "border-warning/40 bg-warning/5 text-fg-muted",
    error: "border-negative/25 bg-negative/5 text-fg-muted",
  } as const;
</script>

<div
  role={tone === "error" ? "alert" : "status"}
  class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-tile border px-4 py-2.5 text-[13px] {toneClass[tone]} {cls}"
>
  <div class="flex min-w-0 items-center gap-2">
    {@render children?.()}
  </div>
  <div class="flex shrink-0 items-center gap-2">
    {@render action?.()}
    {#if onDismiss}
      <button type="button" class="btn btn-sm !px-2" aria-label="Dismiss" onclick={onDismiss}>
        <Icon name="close" size={12} />
      </button>
    {/if}
  </div>
</div>
