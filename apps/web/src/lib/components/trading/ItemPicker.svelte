<script module lang="ts">
  // Instance-unique listbox ids without a caller-supplied id prop.
  let pickerCounter = 0;
</script>

<script lang="ts">
  import { onDestroy } from "svelte";
  import { endpoints, ApiClientError } from "$lib/api";
  import { activeIndexForKey, itemOptionId } from "$lib/item-picker";
  import { formatMoneyCompact } from "@tornscope/shared";
  import type { TradingCatalogItem } from "@tornscope/shared";

  /**
   * Catalog item picker (2.14.0): debounced server search over
   * TornItemCatalog via /api/trading/catalog. The catalog is the only item
   * source — items render as name + type (no images exist in the data).
   *
   * AUD-32 (G-2): APG combobox pattern — the input keeps DOM focus
   * (role="combobox"), results form a role="listbox", and arrow keys move
   * the active descendant (aria-activedescendant) instead of focus.
   * Enter picks the active option, Escape closes. Mouse behaviour is
   * preserved (mousedown pick beats the 150ms blur-close) and hovering
   * an option makes it the active descendant. Index arithmetic lives in
   * $lib/item-picker (unit-tested); superseded searches are aborted.
   */
  let {
    value = null,
    onchange,
    disabled = false,
    placeholder = "Search items…",
    label = "Item",
    id,
  }: {
    value?: TradingCatalogItem | null;
    onchange: (item: TradingCatalogItem | null) => void;
    disabled?: boolean;
    placeholder?: string;
    label?: string;
    id?: string;
  } = $props();

  // svelte-ignore state_referenced_locally -- id is init-only by design
  const listboxId = id ?? `item-picker-listbox-${++pickerCounter}`;

  let query = $state("");
  let results = $state<TradingCatalogItem[]>([]);
  let open = $state(false);
  let searching = $state(false);
  let searchError = $state<string | null>(null);
  let activeIndex = $state(-1);
  let debounce: ReturnType<typeof setTimeout> | undefined;
  let seq = 0;
  let searchController: AbortController | null = null;

  const activeDescendant = $derived.by(() => {
    const active = activeIndex >= 0 ? results[activeIndex] : undefined;
    return active ? itemOptionId(listboxId, active.itemId) : undefined;
  });

  async function runSearch(q: string) {
    const my = ++seq;
    searchController?.abort();
    const controller = new AbortController();
    searchController = controller;
    searching = true;
    searchError = null;
    activeIndex = -1;
    try {
      const res = await endpoints.tradingCatalog(q, 12, { signal: controller.signal });
      if (my !== seq) return;
      results = res;
      open = true;
    } catch (err) {
      if (my !== seq) return;
      // Superseded searches abort silently — the newer search owns the UI.
      if (err instanceof ApiClientError && err.code === "aborted") return;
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
      searchController?.abort();
      results = [];
      open = false;
      searching = false;
      activeIndex = -1;
      return;
    }
    debounce = setTimeout(() => void runSearch(q), 300);
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") {
      if (open) {
        e.preventDefault();
        open = false;
        activeIndex = -1;
      }
      return;
    }
    if (!open || searching || searchError || results.length === 0) return;
    const next = activeIndexForKey(e.key, activeIndex, results.length);
    if (next !== null) {
      e.preventDefault();
      activeIndex = next;
      return;
    }
    if (e.key === "Enter" && activeIndex >= 0) {
      const active = results[activeIndex];
      if (active) {
        e.preventDefault();
        pick(active);
      }
    }
  }

  function pick(item: TradingCatalogItem) {
    onchange(item);
    query = "";
    open = false;
    results = [];
    activeIndex = -1;
  }

  function clear() {
    onchange(null);
    query = "";
    results = [];
    open = false;
    activeIndex = -1;
  }

  onDestroy(() => {
    if (debounce) clearTimeout(debounce);
    searchController?.abort();
  });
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
      role="combobox"
      aria-expanded={open}
      aria-controls={listboxId}
      aria-activedescendant={activeDescendant}
      aria-autocomplete="list"
      aria-label={label}
      {placeholder}
      {disabled}
      bind:value={query}
      oninput={onInput}
      onkeydown={onKeydown}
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
          <div id={listboxId} role="listbox" aria-label={label}>
            {#each results as item, i (item.itemId)}
              <button
                type="button"
                role="option"
                id={itemOptionId(listboxId, item.itemId)}
                aria-selected={i === activeIndex}
                tabindex="-1"
                class="flex w-full items-center justify-between gap-3 px-3 py-2 text-left hover:bg-surface-2 {i === activeIndex ? 'bg-surface-2' : ''}"
                onmousedown={(e) => { e.preventDefault(); pick(item); }}
                onmouseenter={() => (activeIndex = i)}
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
          </div>
        {/if}
      </div>
    {/if}
  {/if}
</div>
