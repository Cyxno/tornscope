<script lang="ts">
  import { endpoints, ApiClientError } from "$lib/api";
  import { formatMoneyCompact } from "@tornscope/shared";
  import type { TradingCatalogItem } from "@tornscope/shared";

  /**
   * Catalog item picker (2.14.0): debounced server search over
   * TornItemCatalog via /api/trading/catalog. The catalog is the only item
   * source — items render as name + type (no images exist in the data).
   */
  let {
    value = null,
    onchange,
    disabled = false,
    placeholder = "Search items…",
    label = "Item",
  }: {
    value?: TradingCatalogItem | null;
    onchange: (item: TradingCatalogItem | null) => void;
    disabled?: boolean;
    placeholder?: string;
    label?: string;
  } = $props();

  let query = $state("");
  let results = $state<TradingCatalogItem[]>([]);
  let open = $state(false);
  let searching = $state(false);
  let searchError = $state<string | null>(null);
  let debounce: ReturnType<typeof setTimeout> | undefined;
  let seq = 0;

  async function runSearch(q: string) {
    const my = ++seq;
    searching = true;
    searchError = null;
    try {
      const res = await endpoints.tradingCatalog(q, 12);
      if (my !== seq) return;
      results = res;
      open = true;
    } catch (err) {
      if (my !== seq) return;
      searchError = err instanceof ApiClientError ? err.message : "Search failed.";
      results = [];
      open = true;
    } finally {
      if (my === seq) searching = false;
    }
  }

  function onInput() {
    if (debounce) clearTimeout(debounce);
    const q = query.trim();
    if (!q) {
      seq++;
      results = [];
      open = false;
      searching = false;
      return;
    }
    debounce = setTimeout(() => void runSearch(q), 300);
  }

  function pick(item: TradingCatalogItem) {
    onchange(item);
    query = "";
    open = false;
    results = [];
  }

  function clear() {
    onchange(null);
    query = "";
    results = [];
    open = false;
  }
</script>

<div class="relative">
  <span class="section-label">{label}</span>
  {#if value}
    <div class="mt-1 flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border bg-surface-2 px-3 py-2">
      <span class="min-w-0">
        <span class="block truncate text-sm font-medium">{value.name}</span>
        <span class="block text-xs text-fg-faint">
          {value.type} · #{value.itemId}{value.marketPrice != null ? ` · ~${formatMoneyCompact(value.marketPrice)}` : " · unpriced"}
        </span>
      </span>
      {#if !disabled}
        <button type="button" class="btn btn-sm btn-danger shrink-0" onclick={clear}>Change</button>
      {/if}
    </div>
  {:else}
    <input
      class="input mt-1 w-full"
      type="search"
      {placeholder}
      {disabled}
      bind:value={query}
      oninput={onInput}
      onfocus={() => { if (results.length) open = true; }}
      onblur={() => setTimeout(() => (open = false), 150)}
      autocomplete="off"
    />
    {#if open}
      <div class="absolute z-20 mt-1 max-h-72 w-full overflow-auto rounded-[var(--radius-control)] border border-border bg-surface shadow-lg">
        {#if searching}
          <p class="px-3 py-2 text-sm text-fg-muted">Searching catalog…</p>
        {:else if searchError}
          <p class="px-3 py-2 text-sm text-negative">{searchError}</p>
        {:else if results.length === 0}
          <p class="px-3 py-2 text-sm text-fg-muted">No catalog items match “{query.trim()}”.</p>
        {:else}
          {#each results as item (item.itemId)}
            <button
              type="button"
              class="flex w-full items-center justify-between gap-3 px-3 py-2 text-left hover:bg-surface-2"
              onmousedown={(e) => { e.preventDefault(); pick(item); }}
            >
              <span class="min-w-0">
                <span class="block truncate text-sm font-medium">{item.name}</span>
                <span class="block text-xs text-fg-faint">{item.type} · #{item.itemId}</span>
              </span>
              <span class="tnum shrink-0 text-sm text-fg-muted">
                {item.marketPrice != null ? `~${formatMoneyCompact(item.marketPrice)}` : "unpriced"}
              </span>
            </button>
          {/each}
        {/if}
      </div>
    {/if}
  {/if}
</div>
