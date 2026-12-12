<script lang="ts">
  import {
    calculateDeal,
    DEAL_CHANNELS,
    DEAL_FEE_PRESETS,
    formatMoneyFull,
    formatSignedMoneyCompact,
    type DealChannel,
    type SavedDealCreateInput,
    type TradingCatalogItem,
  } from "@tornscope/shared";
  import { endpoints } from "$lib/api";
  import ItemPicker from "$lib/components/trading/ItemPicker.svelte";
  import { intInputValue, moneyInputValue } from "$lib/trading-view";

  /**
   * Profit calculator (2.14.2). Uses the SAME calculateDeal implementation
   * as the server (shared package) — the browser can never disagree with
   * saved-deal figures. Fee presets are labelled assumptions (Torn does
   * not publish fees in its API); every fee stays user-overridable.
   * Scenarios are sell-price assumptions vs the item's 30d median
   * observation — explicitly not forecasts.
   */
  let {
    presetItem = null,
    presetBuy = null,
    presetSell = null,
    onSave = undefined,
  }: {
    presetItem?: TradingCatalogItem | null;
    presetBuy?: number | null;
    presetSell?: number | null;
    onSave?: (draft: SavedDealCreateInput) => void;
  } = $props();

  let item = $state<TradingCatalogItem | null>(null);
  let channel = $state<DealChannel>("item_market");
  let feeBpsText = $state(String(DEAL_FEE_PRESETS.item_market.defaultFeeBps));
  let feeTouched = $state(false);
  let buyText = $state("");
  let sellText = $state("");
  let qtyText = $state("1");
  let otherText = $state("");
  let referenceMedian = $state<number | null>(null);
  let analysisSeq = 0;
  let consumedPresetId = $state<number | null>(null);

  // Consume a preset item exactly once, through the same path as a manual
  // pick (so the analysis fetch + scenarios arm). The effect intentionally
  // does NOT read `item` — a user pick afterwards must never snap back.
  $effect(() => {
    if (presetItem && presetItem.itemId !== consumedPresetId) {
      consumedPresetId = presetItem.itemId;
      void onItemChange(presetItem);
    }
  });
  $effect(() => {
    if (presetBuy != null) buyText = String(presetBuy);
  });
  $effect(() => {
    if (presetSell != null) sellText = String(presetSell);
  });

  async function onItemChange(next: TradingCatalogItem | null) {
    item = next;
    referenceMedian = null;
    const mySeq = ++analysisSeq; // bump even when clearing: in-flight analysis must not overwrite a cleared pick
    if (!next) return;
    // Prefill buy from the catalog price the picker already knows.
    if (next.marketPrice != null && next.marketPrice > 0) buyText = String(next.marketPrice);
    try {
      const analysis = await endpoints.tradingItemAnalysis(next.itemId);
      if (mySeq !== analysisSeq) return;
      referenceMedian = analysis.median30d;
      if (analysis.currentPrice != null) buyText = String(analysis.currentPrice);
      if (analysis.median30d != null && sellText === "") sellText = String(analysis.median30d);
    } catch {
      // Analysis is optional here (scenarios just stay disabled); the
      // calculator itself works purely from user inputs.
    }
  }

  function onChannelChange(next: DealChannel) {
    channel = next;
    if (!feeTouched) feeBpsText = String(DEAL_FEE_PRESETS[next].defaultFeeBps);
  }

  function setScenario(factor: number) {
    if (referenceMedian == null) return;
    sellText = String(Math.floor(referenceMedian * factor));
  }

  const parsed = $derived.by(() => {
    const buyPrice = moneyInputValue(buyText);
    const sellPrice = moneyInputValue(sellText);
    const quantity = intInputValue(qtyText);
    const feeBps = intInputValue(feeBpsText);
    const otherCosts = otherText.trim() === "" ? 0 : moneyInputValue(otherText);
    if (buyPrice == null || sellPrice == null || quantity == null || feeBps == null || otherCosts == null) return null;
    if (Number.isNaN(buyPrice) || Number.isNaN(sellPrice) || Number.isNaN(quantity) || Number.isNaN(feeBps) || Number.isNaN(otherCosts)) return null;
    if (quantity <= 0 || feeBps < 0 || feeBps > 10_000) return null;
    try {
      return calculateDeal({ buyPrice, sellPrice, quantity, feeBps, otherCosts });
    } catch {
      return null;
    }
  });

  const preset = $derived(DEAL_FEE_PRESETS[channel]);
  const feeIsCustom = $derived(parsed !== null && Number(feeBpsText) !== preset.defaultFeeBps);
  const feeBpsValue = $derived(intInputValue(feeBpsText));

  function save() {
    if (!item || !parsed || !onSave) return;
    const buyPrice = moneyInputValue(buyText);
    const sellPrice = moneyInputValue(sellText);
    const quantity = intInputValue(qtyText);
    const feeBps = intInputValue(feeBpsText);
    const otherCosts = otherText.trim() === "" ? 0 : moneyInputValue(otherText);
    if (buyPrice == null || sellPrice == null || quantity == null || feeBps == null || otherCosts == null) return;
    if (Number.isNaN(buyPrice) || Number.isNaN(sellPrice) || Number.isNaN(quantity) || Number.isNaN(feeBps) || Number.isNaN(otherCosts)) return;
    onSave({ itemId: item.itemId, buyPrice, sellPrice, quantity, channel, feeBps, otherCosts });
  }
</script>

<div class="grid gap-4 lg:grid-cols-2">
  <div class="space-y-3">
    <ItemPicker value={item} onchange={(v) => void onItemChange(v)} label="Item" />
    <div class="grid gap-3 sm:grid-cols-2">
      <div>
        <label class="section-label" for="deal-buy">Buy per unit $</label>
        <input id="deal-buy" class="input tnum w-full" type="text" inputmode="numeric" placeholder="e.g. 800" bind:value={buyText} />
      </div>
      <div>
        <label class="section-label" for="deal-sell">Sell per unit $</label>
        <input id="deal-sell" class="input tnum w-full" type="text" inputmode="numeric" placeholder="e.g. 1000" bind:value={sellText} />
      </div>
      <div>
        <label class="section-label" for="deal-qty">Quantity</label>
        <input id="deal-qty" class="input tnum w-full" type="text" inputmode="numeric" bind:value={qtyText} />
      </div>
      <div>
        <label class="section-label" for="deal-other">Other costs $ (optional)</label>
        <input id="deal-other" class="input tnum w-full" type="text" inputmode="numeric" placeholder="0" bind:value={otherText} />
      </div>
      <div>
        <label class="section-label" for="deal-channel">Sell channel</label>
        <select id="deal-channel" class="input w-full" value={channel} onchange={(e) => onChannelChange(e.currentTarget.value as DealChannel)}>
          {#each DEAL_CHANNELS as ch (ch)}
            <option value={ch}>{DEAL_FEE_PRESETS[ch].label} — {(DEAL_FEE_PRESETS[ch].defaultFeeBps / 100).toFixed(2).replace(/\.?0+$/, "")}% fee*</option>
          {/each}
        </select>
      </div>
      <div>
        <label class="section-label" for="deal-fee">Sale fee (basis points)</label>
        <input
          id="deal-fee"
          class="input tnum w-full"
          type="text"
          inputmode="numeric"
          bind:value={feeBpsText}
          oninput={() => (feeTouched = true)}
        />
      </div>
    </div>
    <div class="flex flex-wrap items-center gap-2">
      <span class="text-xs text-fg-faint">Scenario sell price vs 30d median{referenceMedian != null ? ` ($${referenceMedian.toLocaleString("en-US")})` : ""}:</span>
      <button class="btn btn-sm" disabled={referenceMedian == null} onclick={() => setScenario(0.9)}>Conservative −10%</button>
      <button class="btn btn-sm" disabled={referenceMedian == null} onclick={() => setScenario(1)}>Realistic = median</button>
      <button class="btn btn-sm" disabled={referenceMedian == null} onclick={() => setScenario(1.1)}>Optimistic +10%</button>
    </div>
    <p class="text-xs text-fg-faint">
      *Assumption: {preset.assumptionNote}
      {#if feeIsCustom}You overrode the preset ({preset.defaultFeeBps} bps) — your value is used.{/if}
      Sale-fee rounding floors to whole dollars. Scenarios are user assumptions, not market forecasts.
    </p>
    {#if onSave}
      <button class="btn btn-accent" disabled={!item || !parsed} onclick={save}>Save as deal</button>
      {#if !item}<p class="text-xs text-fg-faint">Pick an item to save this calculation as a deal.</p>{/if}
    {/if}
  </div>

  <div>
    {#if parsed}
      {@const r = parsed}
      <dl class="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
        <div><dt class="text-fg-faint">Total investment</dt><dd class="tnum font-medium">{formatMoneyFull(r.grossBuy)}</dd></div>
        <div><dt class="text-fg-faint">Gross sale value</dt><dd class="tnum font-medium">{formatMoneyFull(r.grossSell)}</dd></div>
        <div><dt class="text-fg-faint">Sale fee + other costs</dt><dd class="tnum font-medium">{formatMoneyFull(r.totalCosts)}</dd></div>
        <div><dt class="text-fg-faint">Net (theoretical)</dt><dd class="tnum font-medium {r.net >= 0 ? 'text-positive' : 'text-negative'}">{formatSignedMoneyCompact(r.net)}{r.netPct != null ? ` (${r.netPct > 0 ? "+" : ""}${r.netPct}%)` : ""}</dd></div>
        <div><dt class="text-fg-faint">Break-even sell / unit</dt><dd class="tnum font-medium">{formatMoneyFull(r.breakEvenSellPrice)}</dd></div>
        <div><dt class="text-fg-faint">Break-even buy / unit</dt><dd class="tnum font-medium">{formatMoneyFull(r.breakEvenBuyPrice)}</dd></div>
      </dl>
      <p class="mt-3 text-xs text-fg-faint">Theoretical calculation at your prices — selling at the assumed price is never guaranteed.</p>
      {#if feeBpsValue === 10_000}
        <p class="mt-1 text-xs text-fg-faint">At a 100% fee no sell price breaks even; the break-even sell above falls back to your buy price.</p>
      {/if}
    {:else}
      <p class="text-sm text-fg-faint">Enter a valid buy price, sell price, quantity and fee (whole dollars, quantity above zero) to see the calculation.</p>
    {/if}
  </div>
</div>
