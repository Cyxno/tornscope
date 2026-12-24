<script lang="ts">
  import {
    AI_ANALYST_SAMPLE_QUESTIONS,
    type AiAnalystStatusResponse,
    type AnalystAnswer,
  } from "@tornscope/shared";
  import Notice from "$lib/components/Notice.svelte";
  import Panel from "$lib/components/Panel.svelte";
  import StateMessage from "$lib/components/StateMessage.svelte";

  /** 2.18.4 optional read-only analyst — grounded claims, citations, evidence tags. */
  interface Props {
    status: AiAnalystStatusResponse | null;
    answer: AnalystAnswer | null;
    statusError: string | null;
    asking: boolean;
    error: string | null;
    onAsk: (question: string) => void;
    onRetryStatus?: () => void;
  }
  let { status, answer, statusError, asking, error, onAsk, onRetryStatus }: Props = $props();
  let draft = $state("");

  const evidenceLabel = (c: string) => c.replaceAll("_", " ");
  const asOf = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 16).replace("T", " ");
</script>

<div class="mt-6">
  <Notice tone="info">
    <strong>Capability status:</strong>
    {status ? (status.configured ? `Optional provider configured (${status.providerModel})` : "Provider disabled — deterministic grounded synthesis active") : "Loading…"}
    · read-only tools: {status?.tools.length ?? "—"} · max {status?.limits.maxToolCalls ?? "—"} tool calls · {status?.limits.asksPer10Min ?? "—"} asks / 10 min.
    {#if statusError}<span class="block">{statusError}</span>{/if}
    {#if onRetryStatus && statusError}
      <button class="btn btn-sm mt-2" onclick={onRetryStatus}>Retry status</button>
    {/if}
  </Notice>
</div>

<Panel title="Ask the read-only analyst" caption="Grounded in your own analytics tools — no orders, record edits, raw prompt storage or provider secrets">
  <div class="flex flex-wrap gap-2">
    {#each AI_ANALYST_SAMPLE_QUESTIONS as sample (sample)}
      <button class="btn btn-sm" disabled={asking} onclick={() => { draft = sample; onAsk(sample); }}>{sample}</button>
    {/each}
  </div>
  <div class="mt-3 flex gap-2">
    <input class="input flex-1" type="text" maxlength="400" bind:value={draft} placeholder="Ask about your portfolio, signals, risks or backtests…" aria-label="Analyst question" />
    <button class="btn btn-accent" disabled={asking || draft.trim().length < 3} onclick={() => onAsk(draft.trim())}>
      {asking ? "Analyzing…" : "Ask"}
    </button>
  </div>
  {#if error}
    <div class="mt-3"><Notice tone="error">{error}</Notice></div>
  {/if}
</Panel>

{#if asking && !answer}
  <StateMessage state="loading" title="Running read-only tools" />
{:else if answer}
  <div class="mt-6">
    <Panel title="Grounded answer" caption={`Mode: ${answer.mode} · ${answer.toolsCalled.length} read-only tool(s) · as-of ${asOf(answer.asOfSec)} UTC`}>
      {#if answer.insufficientData}
        <Notice tone="warning">Insufficient data for a complete answer — missing values are stated explicitly and never estimated or zero-filled.</Notice>
      {/if}
      <div class="mt-3 space-y-3">
        {#each answer.claims as c, i (i)}
          <div class="rounded border border-[var(--ts-border)] p-3 text-xs">
            <div class="flex flex-wrap items-center gap-2">
              <span class="chip {c.evidenceClass === 'missing_information' ? 'chip-negative' : ''}">{evidenceLabel(c.evidenceClass)}</span>
              {#if c.numericValue != null}<span class="text-fg-faint">grounded numeric: {c.numericValue}</span>{/if}
            </div>
            <p class="mt-1">{c.text}</p>
            {#each c.citations as cite (cite.metric + cite.tool)}
              <p class="mt-1 text-fg-faint">
                Citation: <code>{cite.metric}</code> · {cite.tool} · {cite.window} · {cite.source} · {asOf(cite.asOf)} UTC
              </p>
            {/each}
          </div>
        {/each}
      </div>
      {#if answer.disclosures.length > 0}
        <div class="mt-4">
          <Notice tone="info">
            <strong>Disclosures.</strong>
            {#each answer.disclosures as note}<span class="block">{note}</span>{/each}
          </Notice>
        </div>
      {/if}
    </Panel>
  </div>
{/if}
