<script lang="ts">
  import { initAppearance } from "$lib/appearance-state.svelte";
  import "@fontsource-variable/inter";
  import "@fontsource-variable/newsreader";
  import "@fontsource-variable/newsreader/wght-italic.css";
  import "../app.css";
  import { onMount } from "svelte";
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import Masthead from "$lib/components/editorial/Masthead.svelte";
  import LiveStatusStrip from "$lib/components/editorial/LiveStatusStrip.svelte";
  import { me, refreshMe, startAlertUnreadPolling } from "$lib/state.svelte";
  import { endpoints } from "$lib/api";
  import { env as publicEnv } from "$env/dynamic/public";
  import InstallHint from "$lib/components/InstallHint.svelte";
  import Notice from "$lib/components/Notice.svelte";
  import { registerServiceWorker } from "$lib/pwa";

  initAppearance();

  // Footer status label mirrors the masthead environment chip: production
  // shows "Production"; non-production deployments set PUBLIC_ENV_LABEL.
  const statusLabel = publicEnv.PUBLIC_ENV_LABEL?.trim() || "Production";

  let { children } = $props();

  onMount(() => {
    void refreshMe();
    // The push-only service worker registers at startup (not only from the
    // notification settings): an installed iOS web app must be able to
    // subscribe right after install, and updates apply on next navigation.
    void registerServiceWorker();
    // Alert bell (2.9.0): one shared 60s unread-count poll for every surface.
    startAlertUnreadPolling();
  });

  // First-run flow: without a connected Torn player, route to /welcome.
  // Settings and the Sections Index stay reachable — key management and
  // contents browsing must never be trapped behind onboarding.
  $effect(() => {
    if (
      me.loaded &&
      me.data?.needsOnboarding &&
      page.url.pathname !== "/welcome" &&
      page.url.pathname !== "/settings" &&
      page.url.pathname !== "/sections"
    ) {
      void goto("/welcome");
    }
  });

  let demoError = $state<string | null>(null);

  async function exitDemo() {
    try {
      demoError = null;
      await endpoints.setDemoView(false);
      await refreshMe();
      await goto("/today");
    } catch (err) {
      // Leaving demo must not die silently (an unhandled rejection would keep
      // the banner up with no feedback); surface why it failed inline —
      // the app's one native alert() was retired in 2.12.
      console.error("exitDemo failed", err);
      demoError = err instanceof Error ? err.message : "Could not leave demo view — try again.";
    }
  }
</script>

<!-- 2.13 Editorial shell: masthead + persistent live strip + article column
     + colophon. The permanent sidebar / header / tab-bar shell is retired;
     navigation IA (lib/nav.ts) and all data behavior are unchanged. -->
<div class="flex min-h-screen flex-col bg-bg text-fg" style="padding-bottom: env(safe-area-inset-bottom);">
  <!-- AUD-51 (G-4): skip link — first focusable element, jumps straight to
       the main landmark (id + tabindex="-1" so AT/keyboard focus lands
       there instead of only scrolling). -->
  <a
    href="#main-content"
    class="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-[var(--radius-control)] focus:border focus:border-border focus:bg-surface focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-fg"
  >Skip to main content</a>
  <Masthead />
  <LiveStatusStrip />

  {#if me.data?.isDemo}
    <div class="border-b border-border bg-surface-2">
      <div class="mx-auto max-w-7xl px-4 py-2 sm:px-6">
        <Notice tone="warning">
          <span class="h-1.5 w-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true"></span>
          <span>Demo mode — synthetic seed data, kept separate from any real player account.</span>
          {#snippet action()}
            <button class="btn btn-sm shrink-0" onclick={() => void exitDemo()}>Exit demo</button>
          {/snippet}
        </Notice>
        {#if demoError}
          <Notice tone="error" class="mt-2" onDismiss={() => (demoError = null)}>{demoError}</Notice>
        {/if}
      </div>
    </div>
  {/if}

  <main id="main-content" tabindex="-1" class="page-shell w-full flex-1 outline-none">
    {#if me.loaded && me.error}
      <Notice tone="error" class="mb-8">
        <span>Could not reach the TornScope API: {me.error}</span>
        {#snippet action()}
          <button class="btn btn-sm" onclick={() => void refreshMe()}>Retry</button>
        {/snippet}
      </Notice>
    {/if}
    {@render children()}
  </main>
  <div class="page-shell mb-2">
    <!-- Contextual install hint: iPhone/iPad browsers get the guided
         Add to Home Screen flow, install-capable browsers get the native
         prompt; hidden when installed or dismissed. -->
    <InstallHint />
  </div>

  <footer>
    <div class="mx-auto max-w-7xl px-4 sm:px-6">
      <div class="rule-double"></div>
      <div class="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2 pb-8 pt-3">
        <p class="font-display text-[15px] italic text-fg-muted">TornScope — Play Torn. Track everything. Understand your progress.</p>
        <p class="flex items-center gap-4 text-[11px] font-semibold uppercase tracking-[0.14em] text-fg-faint">
          <a href="/sections" class="transition-colors hover:text-rule">Sections</a>
          <a href="/sync" class="transition-colors hover:text-rule">Sync</a>
          <a href="/settings" class="transition-colors hover:text-rule">Settings</a>
          <a
            href="https://www.torn.com/profiles.php?XID=1816206"
            target="_blank"
            rel="noopener noreferrer"
            class="transition-colors hover:text-rule"
            title="Contact Cyxno on Torn — help, bug reports, private TornScope Docker deployments"
          >Contact</a>
        </p>
      </div>
      <p class="pb-6 text-[11px] leading-relaxed text-fg-faint">
        A private record of your Torn life. <span class="text-fg-muted">{statusLabel}</span> · maintained by
        <a
          href="https://www.torn.com/profiles.php?XID=1816206"
          target="_blank"
          rel="noopener noreferrer"
          class="underline decoration-border underline-offset-2 transition-colors hover:text-fg-muted"
        >Cyxno</a>. Your data stays on the TornScope server hosting this instance.
      </p>
    </div>
  </footer>
</div>
