<script lang="ts">
  import { page } from "$app/state";
  import { env as publicEnv } from "$env/dynamic/public";
  import { me, alertUnread } from "$lib/state.svelte";
  import { isActivePath } from "$lib/nav";
  import Icon from "$lib/components/Icon.svelte";
  import * as td from "$lib/time-display.svelte.js";

  /**
   * Editorial masthead (2.13) — replaces the sidebar/header/tab-bar shell.
   * Newspaper front page furniture: dateline + player on the left, centered
   * serif wordmark, sync/alerts/identity on the right; a gold double rule;
   * then a centered small-caps section row. The Sections Index (/sections)
   * carries every secondary route. Mobile compresses to wordmark + actions
   * over a horizontally scrollable section row — no bottom tab bar.
   * Nav IA itself is unchanged (lib/nav.ts is the one semantic model).
   */
  const envLabel = publicEnv.PUBLIC_ENV_LABEL?.trim() || "Production";
  const PRIMARY = [
    { href: "/today", label: "Live" },
    { href: "/overview", label: "Overview" },
    { href: "/money", label: "Economy" },
    { href: "/trading", label: "Trading" },
    { href: "/progression", label: "Progression" },
    { href: "/combat", label: "Combat" },
    { href: "/timeline", label: "Timeline" },
  ];
  const path = $derived(page.url.pathname);
  const syncTone = $derived(
    me.data?.syncHealth.running ? "bg-accent live-dot" : me.data?.syncHealth.lastSuccessAt ? "bg-positive" : "bg-fg-faint"
  );
  const syncLabel = $derived(
    !me.loaded ? "…" : me.data?.syncHealth.running ? "Syncing" : me.data?.syncHealth.lastSuccessAt ? "Synced" : "Not synced"
  );
  const dateline = $derived(td.displayDate(Math.floor(Date.now() / 1000)));
</script>

<header class="border-b border-border bg-bg" style="padding-top: env(safe-area-inset-top);">
  <div class="mx-auto grid max-w-7xl grid-cols-[1fr_auto_1fr] items-center gap-3 px-4 pt-4 sm:px-6">
    <p class="min-w-0 truncate text-[10.5px] font-medium uppercase tracking-[0.14em] text-fg-faint">
      <span class="hidden sm:inline">{dateline} · </span>{me.data?.torn?.name ?? "TornScope"}
      {#if me.data?.torn}<span class="hidden md:inline"> · Level {me.data.torn.level ?? "—"}</span>{/if}
      <span class="ml-2 hidden rounded-full border border-rule/50 px-1.5 py-px text-[9px] font-semibold tracking-[0.12em] text-rule lg:inline-block" title={`${envLabel} environment`}>{envLabel}</span>
    </p>
    <a href="/today" class="font-display text-[26px] font-semibold leading-none tracking-tight text-fg sm:text-[32px]" aria-label="TornScope — Live">TornScope</a>
    <div class="flex items-center justify-end gap-2">
      <a href="/sync" class="hidden items-center gap-1.5 rounded-full border border-border bg-surface px-2.5 py-1 text-[11px] font-medium text-fg-muted transition-colors hover:border-border-strong hover:text-fg sm:inline-flex" title="Sync status">
        <span class="h-1.5 w-1.5 rounded-full {syncTone}"></span><span class="hidden lg:inline">{syncLabel}</span>
      </a>
      <a href="/alerts" class="relative flex h-9 min-w-9 items-center justify-center rounded-full border border-border bg-surface text-fg-muted transition-colors hover:border-border-strong hover:text-fg" aria-label={`Alerts${alertUnread.count > 0 ? ` (${alertUnread.count} unread)` : ""}`}>
        <Icon name="bell" size={15} />
        {#if alertUnread.count > 0}
          <span class="tnum absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[9px] font-bold text-bg">{alertUnread.count > 99 ? "99+" : alertUnread.count}</span>
        {/if}
      </a>
      <a href="/sections" class="inline-flex h-9 items-center gap-1.5 rounded-md border border-rule/60 px-2.5 text-[11px] font-bold uppercase tracking-[0.12em] text-rule transition-colors hover:bg-rule hover:text-bg" aria-current={path === "/sections" ? "page" : undefined}>
        <Icon name="menu" size={14} /><span class="hidden sm:inline">Sections</span>
      </a>
      <a href="/settings" class="flex h-9 min-w-9 items-center justify-center gap-2 rounded-full border border-border bg-surface px-2 text-[11px] font-medium text-fg-muted transition-colors hover:border-border-strong hover:text-fg" title="Settings" aria-label="Settings">
        {#if me.data?.torn}
          <span class="flex h-6 w-6 items-center justify-center rounded-full bg-surface-2 text-[9px] font-bold text-fg">{me.data.torn.name.slice(0, 2).toUpperCase()}</span>
          <span class="hidden max-w-28 truncate xl:inline">{me.data.torn.name}</span>
        {:else}
          <Icon name="settings" size={14} />
        {/if}
      </a>
    </div>
  </div>
  <div class="mx-auto max-w-7xl px-4 sm:px-6">
    <div class="rule-double mt-3"></div>
    <nav class="flex items-center gap-1 overflow-x-auto py-2 sm:justify-center" aria-label="Primary">
      {#each PRIMARY as link (link.href)}
        {@const active = isActivePath(path, link.href)}
        <a href={link.href} aria-current={active ? "page" : undefined}
           class="relative shrink-0 px-3 py-1.5 text-[11.5px] font-semibold uppercase tracking-[0.14em] transition-colors {active ? 'text-fg' : 'text-fg-muted hover:text-fg'}">
          {link.label}
          {#if active}<span class="absolute inset-x-3 -bottom-px h-[2px] bg-rule" aria-hidden="true"></span>{/if}
        </a>
      {/each}
    </nav>
  </div>
</header>
