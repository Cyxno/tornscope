<script lang="ts">
  import type { CompanionTokenCreatedView, CompanionTokenView } from "@tornscope/shared";
  import { onMount } from "svelte";
  import { endpoints, ApiClientError } from "$lib/api";
  import { formatRelative } from "$lib/reltime";

  /**
   * Trading Companion pairing management (2.14.3). Tokens are shown in
   * plaintext exactly once at creation; afterwards only metadata exists
   * server-side. Revocation is immediate and kills the userscript's
   * access without touching the Torn API key or browser sessions.
   */

  const INSTALL_URL = "/companion/tornscope-companion.user.js";

  let tokens = $state<CompanionTokenView[]>([]);
  let loading = $state(true);
  let disabled = $state(false);
  let error = $state<string | null>(null);
  let label = $state("");
  let expiresDays = $state("");
  let creating = $state(false);
  let fresh = $state<CompanionTokenCreatedView | null>(null);
  let copied = $state(false);
  let confirmRevokeId = $state<string | null>(null);

  async function load(): Promise<void> {
    try {
      const res = await endpoints.companionTokens();
      tokens = res.items;
      disabled = false;
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 404) {
        disabled = true;
      } else {
        error = err instanceof ApiClientError ? err.message : "Could not load Companion tokens.";
      }
    } finally {
      loading = false;
    }
  }

  onMount(() => void load());

  async function create(): Promise<void> {
    creating = true;
    error = null;
    copied = false;
    try {
      fresh = await endpoints.createCompanionToken(
        label.trim() ? label.trim() : undefined,
        expiresDays ? Number(expiresDays) : undefined
      );
      label = "";
      await load();
    } catch (err) {
      error = err instanceof ApiClientError ? err.message : "Could not create a Companion token.";
    } finally {
      creating = false;
    }
  }

  async function revoke(id: string): Promise<void> {
    error = null;
    try {
      await endpoints.revokeCompanionToken(id);
      confirmRevokeId = null;
      await load();
    } catch (err) {
      error = err instanceof ApiClientError ? err.message : "Could not revoke that token.";
    }
  }

  async function copyFresh(): Promise<void> {
    if (!fresh) return;
    try {
      await navigator.clipboard.writeText(fresh.token);
      copied = true;
    } catch {
      copied = false;
    }
  }
</script>

<section aria-labelledby="companion-heading" class="border-t border-border px-5 py-5 sm:px-6 sm:py-6">
  <h2 id="companion-heading" class="kicker text-accent">Trading Companion</h2>
  <p class="mt-2 max-w-2xl text-[13px] leading-relaxed text-fg-muted">
    The Companion is a read-only userscript overlay on Torn.com (Item Market, Bazaar, Trade). It shows your
    TornScope reference prices, scores and price targets in context — it never sends, accepts or changes trades,
    and it never sees your Torn API key. Pair it with a token below: the token grants read access plus
    watchlist-add only, and can be revoked here at any time.
  </p>

  {#if disabled}
    <p class="mt-3 rounded-tile border border-border bg-bg-raise p-4 text-[13px] text-fg-muted">
      The Trading Companion is disabled on this instance (<span class="font-mono">COMPANION_ENABLED=false</span>).
    </p>
  {:else if loading}
    <p class="mt-3 text-[13px] text-fg-muted">Loading pairing tokens…</p>
  {:else}
    <div class="mt-4 flex max-w-xl flex-wrap items-center gap-2.5">
      <input
        id="companion-label"
        type="text"
        bind:value={label}
        maxlength="60"
        placeholder="Label (e.g. Desktop Chrome)"
        autocomplete="off"
        class="input min-w-0 flex-1"
      />
      <select bind:value={expiresDays} class="input" aria-label="Token expiry">
        <option value="">Never expires</option>
        <option value="30">Expires in 30 days</option>
        <option value="90">Expires in 90 days</option>
        <option value="365">Expires in 365 days</option>
      </select>
      <button
        class="btn btn-primary"
        disabled={creating ||
          tokens.filter((t) => t.revokedAt === null && (t.expiresAt === null || t.expiresAt * 1000 > Date.now())).length >= 10}
        onclick={() => void create()}
      >
        {creating ? "Creating…" : "Create pairing token"}
      </button>
    </div>
    <p class="mt-2 text-xs text-fg-faint">
      Install the userscript:
      <a class="text-accent underline" href={INSTALL_URL} target="_blank" rel="noreferrer">tornscope-companion.user.js</a>
      (needs Tampermonkey/Greasemonkey/Violentmonkey), then paste the token into its ⚙ settings together with this
      instance's URL.
    </p>

    {#if error}
      <p class="mt-3 rounded-tile border border-negative/30 bg-negative/5 p-3 text-[13px] text-negative">{error}</p>
    {/if}

    {#if fresh}
      <div class="mt-4 max-w-xl rounded-tile border border-warning/30 bg-warning/5 p-4" role="alert">
        <p class="text-[13px] font-semibold text-warning">Save this token now — it is shown only once</p>
        <div class="mt-2 flex flex-wrap items-center gap-2.5">
          <code class="min-w-0 flex-1 break-all rounded bg-bg px-2.5 py-1.5 font-mono text-xs text-fg">{fresh.token}</code>
          <button class="btn btn-sm" onclick={() => void copyFresh()}>{copied ? "Copied" : "Copy"}</button>
          <button class="btn btn-sm" onclick={() => (fresh = null)}>Done</button>
        </div>
        <p class="mt-2 text-xs leading-relaxed text-fg-muted">
          Paste it into the Companion's settings on Torn.com. If you lose it, revoke this token and create a new one —
          the plaintext cannot be recovered.
        </p>
      </div>
    {/if}

    {#if tokens.length === 0}
      <p class="mt-4 text-[13px] text-fg-muted">No Companion tokens yet.</p>
    {:else}
      <ul class="mt-4 max-w-2xl divide-y divide-border">
        {#each tokens as tok (tok.id)}
          <li class="flex flex-wrap items-center gap-3 py-3">
            <div class="min-w-0 flex-1">
              <p class="text-[13px] font-medium text-fg">
                {tok.label ?? "Unlabelled token"}
                {#if tok.revokedAt !== null}
                  <span class="ml-2 rounded-full border border-negative/40 px-2 py-0.5 text-[11px] text-negative">revoked</span>
                {/if}
              </p>
              <p class="mt-0.5 text-xs text-fg-faint">
                Created {formatRelative(tok.createdAt)}
                · last used {tok.lastUsedAt === null ? "never" : formatRelative(tok.lastUsedAt)}
                · scopes {tok.scopes.join(", ")}
              </p>
            </div>
            {#if tok.revokedAt === null}
              {#if confirmRevokeId === tok.id}
                <span class="flex items-center gap-2">
                  <button class="btn btn-sm btn-danger" onclick={() => void revoke(tok.id)}>Confirm revoke</button>
                  <button class="btn btn-sm" onclick={() => (confirmRevokeId = null)}>Cancel</button>
                </span>
              {:else}
                <button class="btn btn-sm btn-danger" onclick={() => (confirmRevokeId = tok.id)}>Revoke</button>
              {/if}
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
</section>
