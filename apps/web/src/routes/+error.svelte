<script lang="ts">
  import { page } from "$app/state";
</script>

<svelte:head><title>Error · TornScope</title></svelte:head>

<div class="flex min-h-[60vh] flex-col items-center justify-center gap-4 text-center">
  <div class="rule-gold w-24" aria-hidden="true"></div>
  <p class="kicker">Error</p>
  <p class="display-figure text-rule">{page.status}</p>
  <h1 class="font-display text-[26px] font-medium leading-tight text-fg">This page could not be loaded</h1>
  <p class="max-w-md text-sm leading-relaxed text-fg-muted">
    {page.error?.message ?? "An unexpected error occurred"}
  </p>
  <div class="mt-2 flex flex-wrap items-center justify-center gap-2.5">
    <a href="/overview" class="btn btn-primary">
      Back to Overview
    </a>
    <a href="/settings" class="btn">
      Settings
    </a>
  </div>
</div>
