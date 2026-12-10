<script lang="ts">
  import { page } from "$app/state";
  import PageHeader from "$lib/components/PageHeader.svelte";
  import LensSwitcher from "$lib/components/LensSwitcher.svelte";
  import AlertsInbox from "$lib/components/alerts/AlertsInbox.svelte";
  import AlertsRules from "$lib/components/alerts/AlertsRules.svelte";
  import AlertsChannels from "$lib/components/alerts/AlertsChannels.svelte";

  /**
   * Alerts (2.9.0): rules, Discord channels and the in-app inbox. Tabbed IA
   * with ?tab= deep links (same pattern as Settings); the inbox is the
   * default so the bell lands on the notifications themselves.
   */

  const TABS = [
    { id: "inbox", label: "Inbox" },
    { id: "rules", label: "Rules" },
    { id: "channels", label: "Discord channels" },
  ] as const;
  type TabId = (typeof TABS)[number]["id"];
  const TAB_IDS = TABS.map((t) => t.id);
  let activeTab = $state<TabId>("inbox");

  $effect(() => {
    // Initialize once from the URL; invalid values fall back to Inbox.
    const raw = new URLSearchParams(window.location.search).get("tab");
    if (raw && (TAB_IDS as string[]).includes(raw)) activeTab = raw as TabId;
  });

  // Keep the tab in sync with incoming navigations (e.g. a link with ?tab=).
  $effect(() => {
    const raw = page.url.searchParams.get("tab");
    if (raw && (TAB_IDS as string[]).includes(raw) && raw !== activeTab) activeTab = raw as TabId;
  });

  // Back/forward must keep the tab in sync with the URL: switchTab pushes
  // history entries, so popstate has to re-read ?tab=.
  function onPopState(): void {
    const raw = new URLSearchParams(window.location.search).get("tab");
    activeTab = raw && (TAB_IDS as string[]).includes(raw) ? (raw as TabId) : "inbox";
  }

  function switchTab(next: TabId): void {
    activeTab = next;
    const url = new URL(window.location.href);
    if (next === "inbox") url.searchParams.delete("tab");
    else url.searchParams.set("tab", next);
    window.history.pushState({}, "", url);
  }
</script>

<svelte:window onpopstate={onPopState} />

<div class="space-y-8">
  <PageHeader
    eyebrow="System"
    title="Alerts"
    description="Proactive alerts for readiness transitions and net-worth drops — in your inbox and on Discord."
  />

  <nav aria-label="Alerts sections" class="-mx-4 overflow-x-auto border-b border-border px-4 pb-3 md:mx-0 md:overflow-visible md:px-0">
    <LensSwitcher tabs={TABS} active={activeTab} onselect={(id) => switchTab(id as TabId)} label="Alerts sections" idPrefix="alerts" controls={false} />
  </nav>

  <div>
    {#if activeTab === "inbox"}
      <!-- Ruled notices: AlertsInbox renders editorial notices in-component
           (gold rule + dot + the word "Unread" — never color alone);
           actions, read states and batch controls are unchanged. -->
      <p class="kicker">Inbox</p>
      <p class="fig-caption mt-1.5 mb-4">Notices newest first. Unread entries are marked with a gold rule and the word “Unread”.</p>
      <AlertsInbox />
    {:else if activeTab === "rules"}
      <p class="kicker">Rules</p>
      <p class="fig-caption mt-1.5 mb-4">What fires an alert, and when it stays quiet.</p>
      <AlertsRules />
    {:else}
      <p class="kicker">Discord channels</p>
      <p class="fig-caption mt-1.5 mb-4">Where alerts are also delivered outside TornScope.</p>
      <AlertsChannels />
    {/if}
  </div>
</div>

