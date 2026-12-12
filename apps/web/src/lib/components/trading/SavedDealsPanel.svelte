<script lang="ts">
  import {
    DEAL_STATUSES,
    formatDate,
    formatMoneyFull,
    formatSignedMoneyCompact,
    type DealStatus,
    type SavedDealUpdateInput,
    type SavedDealView,
  } from "@tornscope/shared";
  import ConfirmDialog from "$lib/components/ConfirmDialog.svelte";
  import { formatChangePct } from "$lib/trading-view";

  /**
   * Saved deals list (2.14.2): personal plans with at-save expectations.
   * Status changes are labels only — this panel never creates journal
   * transactions or changes portfolio figures.
   */
  let {
    deals,
    busy = false,
    onUpdate,
    onDelete,
  }: {
    deals: SavedDealView[];
    busy?: boolean;
    onUpdate: (id: string, patch: SavedDealUpdateInput) => void;
    onDelete: (id: string) => void;
  } = $props();

  let deleteTarget = $state<SavedDealView | null>(null);
  let confirmDelete = $state(false);

  const STATUS_LABELS: Record<DealStatus, string> = {
    watching: "Watching",
    interested: "Interested",
    purchased: "Purchased (label only)",
    sold: "Sold (label only)",
    rejected: "Rejected",
  };
</script>

<ul class="divide-y divide-border">
  {#each deals as d (d.id)}
    <li class="flex flex-wrap items-center justify-between gap-3 py-3">
      <div class="min-w-0">
        <p class="font-medium">{d.name ?? `Item #${d.itemId}`}</p>
        <p class="text-xs text-fg-faint">
          Buy {formatMoneyFull(d.buyPrice)} → Sell {formatMoneyFull(d.sellPrice)} × {d.quantity} · fee {d.feeBps} bps · saved {formatDate(d.createdAt)}
        </p>
        {#if d.note}<p class="text-sm text-fg-muted">{d.note}</p>{/if}
      </div>
      <span class="tnum {d.expectedNet >= 0 ? 'text-positive' : 'text-negative'}">
        {formatSignedMoneyCompact(d.expectedNet)} <span class="text-fg-faint">({formatChangePct(d.expectedNetPct)}) expected</span>
      </span>
      <div class="flex items-center gap-2">
        <label class="sr-only" for={`deal-status-${d.id}`}>Status for {d.name ?? d.itemId}</label>
        <select
          id={`deal-status-${d.id}`}
          class="input"
          disabled={busy}
          value={d.status}
          onchange={(e) => onUpdate(d.id, { status: e.currentTarget.value as DealStatus })}
        >
          {#each DEAL_STATUSES as s (s)}
            <option value={s}>{STATUS_LABELS[s]}</option>
          {/each}
        </select>
        <button
          class="btn btn-sm btn-danger"
          disabled={busy}
          onclick={() => {
            deleteTarget = d;
            confirmDelete = true;
          }}
        >
          Delete
        </button>
      </div>
    </li>
  {/each}
</ul>

<ConfirmDialog
  bind:open={confirmDelete}
  title="Delete this saved deal?"
  body={deleteTarget ? `Removes the saved plan for ${deleteTarget.name ?? `Item #${deleteTarget.itemId}`}. Your trading journal and portfolio are not affected.` : ""}
  confirmLabel="Delete deal"
  onconfirm={() => {
    if (deleteTarget) onDelete(deleteTarget.id);
  }}
/>
