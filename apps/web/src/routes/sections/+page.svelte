<script lang="ts">
  import { ALL_NAV_ITEMS } from "$lib/nav";
  import { page } from "$app/state";
  import EditorialSection from "$lib/components/editorial/EditorialSection.svelte";

  /**
   * Sections Index (2.13) — the newspaper contents page. Every user-facing
   * route (the lib/nav.ts model, test-pinned to the filesystem) is listed
   * exactly once under five desks, with a one-line description of what the
   * reader will find there. Reached from the masthead "Sections" button;
   * this page is itself in the model as a persistent affordance.
   */
  const DESKS: Array<{ id: string; title: string; standfirst: string; hrefs: string[] }> = [
    {
      id: "finance",
      title: "Finance",
      standfirst: "Money, assets and movement — what you earned, spent and still own.",
      hrefs: ["/money", "/stocks", "/trading", "/travel"],
    },
    {
      id: "character",
      title: "Character",
      standfirst: "Battlestats, training and the long development of the account.",
      hrefs: ["/progression", "/energy", "/education", "/merits", "/drugs"],
    },
    {
      id: "play",
      title: "Play",
      standfirst: "Combat, crime and the activities the stats are made of.",
      hrefs: ["/combat", "/crimes", "/faction", "/activity", "/casino", "/rewards-games", "/rewards", "/hunting"],
    },
    {
      id: "record",
      title: "Record",
      standfirst: "The history itself — days, events, signals and goals.",
      hrefs: ["/today", "/overview", "/timeline", "/logs", "/insights", "/goals"],
    },
    {
      id: "system",
      title: "System",
      standfirst: "Alerts, settings and the machinery keeping the record.",
      hrefs: ["/alerts", "/settings", "/sync", "/system", "/changelog", "/sections", "/welcome"],
    },
  ];

  const DESCRIPTIONS: Record<string, string> = {
    "/money": "Net worth, income, true costs, asset conversions and the cash ledger.",
    "/stocks": "Holdings, values and stock performance.",
    "/trading": "Your trade journal — watchlist, portfolio cost basis, realized and unrealized P&L.",
    "/travel": "Trips abroad, items carried and estimated profit.",
    "/progression": "Battlestat development, training history and milestones.",
    "/energy": "Where energy comes from, where it goes, and what remains unresolved.",
    "/education": "Courses in progress and completed, with effects.",
    "/merits": "Merit points, upgrades purchased and their combined effects.",
    "/drugs": "Consumption logged, estimated value and effects.",
    "/combat": "Attacks made and received, outcomes, respect and opponents.",
    "/crimes": "Attempts, success rates and total value.",
    "/faction": "Your faction, its wars and organized crime participation.",
    "/activity": "What you have been doing, summarised from the record.",
    "/casino": "Games played and their outcomes.",
    "/rewards-games": "The rewards and games hub — casino, rewards and hunting.",
    "/rewards": "Bonuses and rewards claimed.",
    "/hunting": "Targets hunted and what they returned.",
    "/today": "Live now — resources, cooldowns, travel and today’s record.",
    "/overview": "The long view — net worth, goals and the story of the account.",
    "/timeline": "Every recorded event, in order.",
    "/logs": "Torn log types, volumes and coverage.",
    "/insights": "Signals and patterns drawn from the whole history.",
    "/goals": "Targets you set, and honest progress toward them.",
    "/alerts": "Notifications that need you, and the history of those that did.",
    "/settings": "Appearance, API access and personal preferences.",
    "/sync": "Collection health — when data last arrived and whether it is flowing.",
    "/system": "Instance health, runtime status and diagnostics.",
    "/changelog": "What changed in each TornScope release.",
    "/sections": "This index — every section of the paper, by desk.",
    "/welcome": "First-run setup: connect a Torn player profile.",
  };

  const byHref = new Map(ALL_NAV_ITEMS.map((i) => [i.href, i]));
  const path = $derived(page.url.pathname);
</script>

<svelte:head><title>Sections · TornScope</title></svelte:head>

<div class="mx-auto max-w-5xl space-y-10">
  <header class="rule-double pt-4">
    <p class="kicker">Contents</p>
    <h1 class="font-display mt-1.5 text-[34px] font-medium leading-[1.05] tracking-[-0.01em] text-fg sm:text-[42px]">Sections</h1>
    <p class="fig-caption mt-2 max-w-2xl text-[14px]">Every part of the record, arranged by desk. Begin at <a href="/today" class="text-link font-semibold not-italic">Live</a> for right now; the <a href="/overview" class="text-link font-semibold not-italic">Overview</a> keeps the long view.</p>
  </header>

  {#each DESKS as desk (desk.id)}
    <EditorialSection kicker={`Desk ${desk.id}`} title={desk.title} lede={desk.standfirst}>
      <ul class="divide-y divide-border/70 border-y border-border">
        {#each desk.hrefs as href (href)}
          {@const item = byHref.get(href)}
          {#if item}
            <li>
              <a href={href} aria-current={path === href ? "page" : undefined} class="group flex min-h-[48px] items-baseline gap-4 py-3">
                <span class="font-display w-40 shrink-0 text-[17px] font-medium text-fg group-hover:text-rule sm:w-52">{item.label}{#if path === href}<span class="ml-2 text-[11px] font-bold uppercase tracking-[0.12em] text-rule">Reading</span>{/if}</span>
                <span class="min-w-0 text-[13px] leading-snug text-fg-muted">{DESCRIPTIONS[href] ?? ""}</span>
                <span class="ml-auto shrink-0 text-fg-faint transition-transform group-hover:translate-x-0.5" aria-hidden="true">→</span>
              </a>
            </li>
          {/if}
        {/each}
      </ul>
    </EditorialSection>
  {/each}

  <p class="fig-caption border-t border-border pt-3">TornScope — Play Torn. Track everything. Understand your progress.</p>
</div>
