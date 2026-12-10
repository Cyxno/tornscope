<script lang="ts">
  import type { Snippet } from "svelte";

  /**
   * The one page-header pattern: quiet eyebrow, serif display title,
   * concise description, actions (date controls / primary action) aligned
   * right. Every major page mounts this — no page invents its own header.
   */
  let { eyebrow, trail, title, description, actions }: { eyebrow?: string; trail?: string; title: string; description?: string; actions?: Snippet } = $props();
</script>

<header class="rule-double flex flex-wrap items-end justify-between gap-x-8 gap-y-4 pt-4">
  <div class="max-w-2xl space-y-2">
    {#if eyebrow || trail}
      <p class="kicker flex items-center gap-2.5">
        <span class="inline-block h-[2px] w-6 bg-rule" aria-hidden="true"></span>
        <span>{eyebrow ?? trail}</span>
        {#if eyebrow && trail}
          <span class="normal-case tracking-normal text-fg-faint" aria-hidden="true">·</span>
          <span class="text-fg-faint">{trail}</span>
        {/if}
      </p>
    {/if}
    <h1 class="font-display text-[34px] font-medium leading-[1.05] tracking-[-0.01em] text-fg sm:text-[42px]">{title}</h1>
    {#if description}
      <p class="max-w-xl text-[14px] leading-relaxed text-fg-muted">{description}</p>
    {/if}
  </div>
  {#if actions}
    <div class="flex flex-wrap items-center gap-3">{@render actions()}</div>
  {/if}
</header>
