<script lang="ts">
  import type { Snippet } from "svelte";
  import ProvenanceBadge from "./ProvenanceBadge.svelte";
  import ConfidenceBadge from "./ConfidenceBadge.svelte";
  import type { DataConfidenceMetaDto } from "@tornscope/shared";

  /**
   * KPI card (v0.3, 2.12): the card-form sibling of Stat for standalone
   * metric tiles. Same visual language — quiet label, tabular value, the
   * confidence/provenance badges, DeltaChip slot, skeleton — in a Panel
   * surface. Values arrive pre-formatted strings; unavailable figures are
   * the caller's "—" (never a fabricated zero), matching Stat's contract.
   * `footer` carries optional trend content (e.g. a sparkline of a series
   * the page already fetched).
   */
  let {
    label,
    value,
    delta,
    provenance,
    tone = "neutral",
    valueSize = "kpi",
    sub,
    title,
    confidence,
    confidenceTooltip,
    loading = false,
    footer,
    flat = false,
    class: cls = "",
  }: {
    label: string;
    value: string;
    /** Rich delta rendering (DeltaChip); rendered beside the value. */
    delta?: Snippet;
    provenance?: "exact" | "derived" | "estimated" | "inferred";
    tone?: "neutral" | "positive" | "negative" | "accent";
    /** "hero" enlarges the value for the page's primary KPI; "display" is the
     *  40px hero-numeral scale (crimes hero row); "md" shrinks for long values. */
    valueSize?: "kpi" | "hero" | "display" | "md";
    sub?: Snippet | string | null;
    /** Optional tooltip clarifying what the figure means. */
    title?: string | null;
    confidence?: DataConfidenceMetaDto | null;
    confidenceTooltip?: string | undefined;
    /** Reserve stable space while the figure is being fetched. */
    loading?: boolean;
    footer?: Snippet;
    /** Drop the panel shadow when the card sits inside a Panel surface. */
    flat?: boolean;
    class?: string;
  } = $props();

  const toneClass = {
    neutral: "text-fg",
    positive: "text-positive",
    negative: "text-negative",
    accent: "text-accent",
  };
  const sizeClass = {
    kpi: "serif-num text-[28px] font-medium leading-none",
    hero: "serif-num text-[38px] font-medium leading-none",
    display: "serif-num text-[48px] font-medium leading-none",
    md: "serif-num text-[20px] font-medium",
  };
</script>

<div class="flex h-full flex-col rounded-card border border-border bg-surface p-4 sm:p-5 {flat ? '' : 'shadow-panel'} {cls}">
  <div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
    <span class="inline-flex min-w-0 items-center gap-2 text-[10px] font-bold uppercase tracking-[0.16em] text-fg-faint" title={title ?? undefined}><span class="inline-block h-[2px] w-4 shrink-0 bg-rule" aria-hidden="true"></span><span class="truncate">{label}</span></span>
    <span class="inline-flex items-center gap-1.5">
      <ConfidenceBadge meta={confidence} tooltip={confidenceTooltip} />
      {#if provenance}<ProvenanceBadge level={provenance} />{/if}
    </span>
  </div>
  {#if loading}
    <div class="skeleton mt-2.5 h-7 w-24"></div>
  {:else}
    <div class="mt-2 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
      <span class="tnum {sizeClass[valueSize]} {toneClass[tone]}" title={title ?? undefined}>{value}</span>
      {#if delta}{@render delta()}{/if}
    </div>
  {/if}
  {#if sub}
    <div class="mt-1 text-[11.5px] leading-relaxed text-fg-muted" title={title ?? undefined}>
      {#if typeof sub === "string"}{sub}{:else}{@render sub()}{/if}
    </div>
  {/if}
  {#if footer}
    <div class="mt-auto pt-3">{@render footer()}</div>
  {/if}
</div>
