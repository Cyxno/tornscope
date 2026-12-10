<script lang="ts">
  import Icon from "$lib/components/Icon.svelte";
  import PageHeader from "$lib/components/PageHeader.svelte";

  /**
   * Rewards & games hub (2.5.3) — the navigating parent of the Casino,
   * Rewards and Hunting pages. A light wayfinding page, not an analytics
   * surface: it routes into the three cluster pages without duplicating
   * any of their data (no API calls by design).
   */
  const destinations = [
    {
      href: "/casino",
      icon: "slots",
      title: "Casino",
      description: "Your logged casino play — exact cash wagers and returns per game, with best and worst sessions. Descriptive history only.",
    },
    {
      href: "/rewards",
      icon: "cache",
      title: "Openables & rewards",
      description: "Supply packs, caches, wallets and similar openings — what went in, what came out, valued at market prices where the catalog allows.",
    },
    {
      href: "/hunting",
      icon: "hunting",
      title: "Hunting",
      description: "Logged hunting sessions — exact bait costs and prey-sale income, with the hunting-skill trajectory they record.",
    },
  ] as const;
</script>

<div class="space-y-8 lg:space-y-10">
  <PageHeader
    eyebrow="Analytics"
    title="Rewards & games"
    description="The side-income cluster: what you won at the tables, opened from caches, and earned in the fields. Each page is its own retrospective — this hub just points the way."
  />

  <div class="grid grid-cols-1 gap-6 md:grid-cols-3 md:gap-0 md:divide-x md:divide-border">
    {#each destinations as d (d.href)}
      <a
        href={d.href}
        class="group flex min-w-0 flex-col gap-2.5 border-t-2 border-border-strong pt-4 md:px-6 md:first:pl-0 md:last:pr-0"
      >
        <span class="flex items-center gap-2.5">
          <Icon name={d.icon} size={18} class="shrink-0 text-accent" />
          <span class="font-display min-w-0 truncate text-[19px] font-medium leading-tight text-fg group-hover:text-accent">{d.title}</span>
          <Icon
            name="arrow-up-right"
            size={14}
            class="ml-auto shrink-0 text-fg-faint transition-transform duration-150 group-hover:-translate-y-0.5 group-hover:translate-x-0.5"
          />
        </span>
        <span class="fig-caption max-w-none text-[13px] not-italic">{d.description}</span>
      </a>
    {/each}
  </div>
</div>
