<script lang="ts">
  import type { AccountEffect } from "@tornscope/shared";

  /**
   * Account effects list (v0.3): combined active bonuses (merits +
   * completed courses) shared by the Education and Merits pages — the two
   * pages previously duplicated this rendering with drift (the Merits copy
   * hardcoded education contributions as positive gains; direction is now
   * honored in both). Values/sorting are presentation-only derivations of
   * the payload rows; sources are never summed.
   *
   * variant "flat": single sorted list with per-source chips (Education).
   * variant "grouped": group headings + two-column grid (Merits).
   */
  let {
    effects,
    unknownEffects = [],
    variant = "flat",
  }: {
    effects: AccountEffect[];
    unknownEffects?: string[];
    variant?: "flat" | "grouped";
  } = $props();

  const UNIT_ORDER = { percent: 0, flat: 1, special: 2 } as const;
  function rowUnit(effect: AccountEffect): "percent" | "flat" | "special" {
    return effect.merit?.unit ?? effect.education?.unit ?? "special";
  }

  const sorted = $derived(
    [...effects].sort(
      (a, b) => a.group.localeCompare(b.group) || UNIT_ORDER[rowUnit(a)] - UNIT_ORDER[rowUnit(b)] || a.label.localeCompare(b.label),
    ),
  );
  const groups = $derived.by(() => {
    const map = new Map<string, AccountEffect[]>();
    for (const row of sorted) {
      const list = map.get(row.group) ?? [];
      list.push(row);
      map.set(row.group, list);
    }
    return [...map.entries()];
  });
</script>

{#snippet valueSpans(effect: AccountEffect)}
  <span class="tnum shrink-0 text-right">
    {#if effect.merit}
      <span class={`font-semibold ${effect.merit.direction === "increase" ? "text-positive" : "text-accent"}`}>
        {effect.merit.direction === "reduce" ? "−" : "+"}{effect.merit.total}{effect.merit.unit === "percent" ? "%" : ""}
      </span>
      {#if variant === "flat"}
        <span class="text-[10px] text-fg-faint"> merit{effect.merit.unit === "special" ? " · per rank" : ""}</span>
      {:else if effect.merit.unit !== "percent"}
        <span class="text-[11px] font-normal text-fg-faint">{effect.merit.unit === "special" ? "per rank" : "flat"}</span>
      {/if}
    {/if}
    {#if effect.education}
      <span class={`font-semibold ${effect.education.direction === "increase" ? "text-positive" : "text-accent"}`}>
        {effect.education.direction === "reduce" ? "−" : "+"}{effect.education.total}{effect.education.unit === "percent" ? "%" : ""}
      </span>
      <span class="{variant === 'flat' ? 'text-[10px]' : 'text-[11px] font-normal'} text-fg-faint"> courses ({effect.education.courses})</span>
    {/if}
  </span>
{/snippet}

{#if variant === "flat"}
  <ul class="space-y-2 text-[13px]">
    {#each sorted as effect (effect.key)}
      <li class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span class="min-w-0">
          <span class="text-fg">{effect.label}</span>
          {#each effect.sources as source (source)}
            <span class="chip chip-quiet chip-xs">{source === "merits" ? "Merits" : "Education"}</span>
          {/each}
        </span>
        {@render valueSpans(effect)}
      </li>
    {/each}
    {#each unknownEffects as text (text)}
      <li class="flex min-w-0 items-baseline justify-between gap-3">
        <span class="min-w-0 text-fg-muted">{text}</span>
        <span class="chip chip-quiet chip-xs">Education · not quantified</span>
      </li>
    {/each}
  </ul>
{:else}
  {#each groups as [group, rows] (group)}
    <div class="mt-3 first:mt-2">
      <p class="text-[10px] font-medium uppercase tracking-[0.14em] text-fg-faint">{group}</p>
      <ul class="mt-1.5 grid grid-cols-1 gap-x-8 gap-y-2 text-[13px] md:grid-cols-2">
        {#each rows as effect (effect.key)}
          <li class="flex min-w-0 items-baseline justify-between gap-3">
            <span class="min-w-0 truncate text-fg-muted">
              {effect.label}
              {#if effect.merit?.unit === "special"}<span class="text-fg-faint"> · {effect.merit.appliesTo}</span>{/if}
              {#if effect.merit}<span class="text-fg-faint"> · rank {effect.merit.level}</span>{/if}
              {#if effect.education}<span class="chip chip-quiet chip-xs">Education</span>{/if}
            </span>
            {@render valueSpans(effect)}
          </li>
        {/each}
      </ul>
    </div>
  {/each}
  {#if unknownEffects.length > 0}
    <ul class="mt-3 space-y-1 border-t border-border/60 pt-2.5 text-[12px] text-fg-muted">
      {#each unknownEffects as text (text)}
        <li class="flex min-w-0 items-baseline justify-between gap-3">
          <span class="min-w-0">{text}</span>
          <span class="chip chip-quiet chip-xs">Education · not quantified</span>
        </li>
      {/each}
    </ul>
  {/if}
{/if}
