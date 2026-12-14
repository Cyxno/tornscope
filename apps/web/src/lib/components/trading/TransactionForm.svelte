<script lang="ts">
  import { untrack } from "svelte";
  import type { TradingCatalogItem, TradingTransactionType, TradingTransactionView } from "@tornscope/shared";
  import ItemPicker from "./ItemPicker.svelte";
  import Notice from "../Notice.svelte";
  import { TX_TYPE_LABELS, localInputToUnix, txDraftError, txDraftPayload, unixToLocalInput, type TxDraft } from "$lib/trading-view";

  /**
   * Create/edit form for one ledger transaction. Emits a payload object;
   * the parent performs the API call. Validation mirrors the server rules
   * for UX — the server remains authoritative (strict Zod).
   */
  let {
    initial = null,
    presetItem = null,
    busy = false,
    submitLabel = "Add transaction",
    onsubmit,
    oncancel,
  }: {
    initial?: TradingTransactionView | null;
    presetItem?: TradingCatalogItem | null;
    busy?: boolean;
    submitLabel?: string;
    onsubmit: (payload: Record<string, unknown>) => void;
    oncancel?: () => void;
  } = $props();

  // The form mounts fresh per create/edit — seed fields once from the
  // initial props (untrack: intentional capture, not a missed derivation).
  const seed = untrack(() => ({
    editing: initial != null,
    type: (initial?.type ?? "buy") as TradingTransactionType,
    item: (presetItem ??
      (initial?.itemId != null ? { itemId: initial.itemId, name: initial.itemName ?? `Item #${initial.itemId}`, type: "", marketPrice: null, priceUpdatedAt: null } : null)) as TradingCatalogItem | null,
    quantity: initial ? String(initial.quantity) : "",
    unitPrice: initial?.unitPrice != null ? String(initial.unitPrice) : "",
    fee: initial?.fee ? String(initial.fee) : "",
    amount: initial?.itemId == null && initial?.totalValue != null ? String(initial.totalValue) : "",
    occurredAtLocal: initial ? unixToLocalInput(initial.occurredAt) : "",
    note: initial?.note ?? "",
  }));
  const editing = seed.editing;
  let type = $state<TradingTransactionType>(seed.type);
  let item = $state<TradingCatalogItem | null>(seed.item);
  let quantity = $state(seed.quantity);
  let unitPrice = $state(seed.unitPrice);
  let fee = $state(seed.fee);
  let amount = $state(seed.amount);
  let occurredAtLocal = $state(seed.occurredAtLocal);
  let note = $state(seed.note);
  let formError = $state<string | null>(null);

  const isCashType = $derived(type === "deposit" || type === "withdrawal");
  const cashMode = $derived(isCashType && item == null);

  function submit() {
    const draft: TxDraft = {
      type,
      itemId: item?.itemId ?? null,
      quantity,
      unitPrice,
      fee,
      amount,
      note,
    };
    const resolvedOccurredAt = localInputToUnix(occurredAtLocal) ?? (editing && initial ? initial.occurredAt : null);
    const problem = txDraftError(draft, { editing, occurredAtSec: resolvedOccurredAt });
    if (problem) {
      formError = problem;
      return;
    }
    formError = null;
    onsubmit(txDraftPayload(draft, localInputToUnix(occurredAtLocal) ?? (editing && initial ? initial.occurredAt : null)));
  }
</script>

<form
  class="space-y-3"
  onsubmit={(e) => { e.preventDefault(); if (!busy) submit(); }}
>
  <div class="grid gap-3 sm:grid-cols-2">
    <div>
      <label class="section-label" for="tx-type">Type</label>
      <select id="tx-type" class="input mt-1 w-full" bind:value={type} disabled={busy}>
        {#each Object.entries(TX_TYPE_LABELS) as [value, label] (value)}
          <option {value}>{label}</option>
        {/each}
      </select>
    </div>
    <div>
      <label class="section-label" for="tx-when">Date &amp; time</label>
      <input id="tx-when" class="input mt-1 w-full" type="datetime-local" bind:value={occurredAtLocal} disabled={busy} />
    </div>
  </div>

  {#if isCashType}
    <p class="text-xs text-fg-muted">
      Pick an item for an item movement, or leave it clear for a cash deposit/withdrawal (never counted as profit or loss).
    </p>
  {/if}

  <ItemPicker value={item} disabled={busy} onchange={(v) => (item = v)} placeholder={isCashType ? "Item (optional for cash)…" : "Search items…"} />

  <div class="grid gap-3 sm:grid-cols-3">
    {#if cashMode}
      <div>
        <label class="section-label" for="tx-amount">Cash amount</label>
        <input id="tx-amount" class="input tnum mt-1 w-full" type="text" inputmode="numeric" placeholder="0" bind:value={amount} disabled={busy} />
      </div>
    {:else}
      <div>
        <label class="section-label" for="tx-qty">Quantity{#if type === "adjustment"} (±){/if}</label>
        <input id="tx-qty" class="input tnum mt-1 w-full" type="text" inputmode="numeric" placeholder="0" bind:value={quantity} disabled={busy} />
      </div>
      {#if type !== "withdrawal"}
        <div>
          <label class="section-label" for="tx-price">Price each{#if type === "buy" || type === "sell"} (blank = unknown){/if}</label>
          <input id="tx-price" class="input tnum mt-1 w-full" type="text" inputmode="numeric" placeholder="unknown" bind:value={unitPrice} disabled={busy} />
        </div>
      {/if}
    {/if}
    {#if type === "buy" || type === "sell" || cashMode}
      <div>
        <label class="section-label" for="tx-fee">Fee</label>
        <input id="tx-fee" class="input tnum mt-1 w-full" type="text" inputmode="numeric" placeholder="0" bind:value={fee} disabled={busy} />
      </div>
    {/if}
  </div>

  <div>
    <label class="section-label" for="tx-note">Note (optional)</label>
    <input id="tx-note" class="input mt-1 w-full" type="text" maxlength="280" placeholder="e.g. bazaar flip" bind:value={note} disabled={busy} />
  </div>

  {#if type === "buy" || type === "sell"}
    <p class="text-xs text-fg-muted">
      Buy fees count toward your cost basis; sell fees reduce what you actually received. Leaving the price blank records an unknown
      cost basis — it is never guessed from the current market price.
    </p>
  {/if}

  {#if type === "withdrawal" && item}
    <p class="text-xs text-fg-muted">
      Item withdrawals reduce your cost basis proportionally — no price or fee applies, and no profit/loss is recorded.
    </p>
  {/if}

  {#if type === "adjustment" || type === "deposit"}
    <p class="text-xs text-fg-muted">
      No fee applies to {type === "adjustment" ? "adjustments" : "deposits"}. A priced {type === "adjustment" ? "adjustment" : "deposit"} moves cost basis by quantity × price each.
    </p>
  {/if}

  {#if formError}
    <Notice tone="error">{formError}</Notice>
  {/if}

  <div class="flex flex-wrap gap-2">
    <button type="submit" class="btn btn-accent" disabled={busy}>{busy ? "Saving…" : submitLabel}</button>
    {#if oncancel}
      <button type="button" class="btn" disabled={busy} onclick={oncancel}>Cancel</button>
    {/if}
  </div>
</form>
