<script lang="ts">
  import type { CompanionScope, CompanionTokenCreatedView, CompanionTokenView } from "@tornscope/shared";
  import { onMount } from "svelte";
  import { endpoints, ApiClientError } from "$lib/api";
  import { formatRelative } from "$lib/reltime";

  /**
   * TornScope Companion settings (2.15.0 dedicated tab). Pairing tokens
   * are shown in plaintext exactly once at creation; afterwards only
   * metadata exists server-side. Revocation is immediate and kills the
   * userscript's access without touching the Torn API key or browser
   * sessions. Browser install state cannot be detected from here — see
   * the explicit note below.
   */

  const INSTALL_PATH = "/companion/tornscope-companion.user.js";

  let tokens = $state<CompanionTokenView[]>([]);
  let loading = $state(true);
  let disabled = $state(false);
  let error = $state<string | null>(null);
  let label = $state("");
  // AUD-11: the server default (omitted expiresInDays) is 90 days, so the
  // select now defaults to 90 explicitly instead of a misleading
  // "Never expires" that actually created a 90-day token.
  let expiresDays = $state("90");
  let scopeChoice = $state<"readonly" | "current" | "with-player">("current");
  let creating = $state(false);
  let fresh = $state<CompanionTokenCreatedView | null>(null);
  let copied = $state(false);
  let confirmRevokeId = $state<string | null>(null);
  // AUD-51: busy-guard so a double-click cannot revoke twice concurrently.
  let revokingId = $state<string | null>(null);

  // What this instance actually offers at the install/update URL right
  // now (fetched, not assumed): version from the metadata banner, and
  // whether the instance-specific update channel is configured.
  let offeredVersion = $state<string | null>(null);
  let updateChannel = $state<"instance" | "unconfigured" | "missing-bundle" | "unknown">("unknown");
  const instanceOrigin = $derived(typeof window !== "undefined" ? window.location.origin : "");
  const installUrl = $derived(`${instanceOrigin}${INSTALL_PATH}`);
  const insecureInstance = $derived(typeof window !== "undefined" && window.location.protocol === "http:");

  async function loadOfferedUserscript(): Promise<void> {
    try {
      const res = await fetch(INSTALL_PATH, { headers: { accept: "application/javascript" } });
      const channelHeader = res.headers.get("x-tornscope-update-channel");
      updateChannel =
        channelHeader === "instance" || channelHeader === "unconfigured" || channelHeader === "missing-bundle"
          ? channelHeader
          : "unknown";
      const text = await res.text();
      const m = text.match(/^\/\/\s*@version\s+(\S+)/m);
      offeredVersion = m?.[1] ?? null;
    } catch {
      offeredVersion = null;
      updateChannel = "unknown";
    }
  }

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

  onMount(() => {
    void load();
    void loadOfferedUserscript();
  });

  async function create(): Promise<void> {
    creating = true;
    error = null;
    copied = false;
    try {
      const scopes: CompanionScope[] =
        scopeChoice === "readonly"
          ? ["context:read"]
          : scopeChoice === "with-player"
            ? ["context:read", "watchlist:write", "player:read"]
            : ["context:read", "watchlist:write"];
      fresh = await endpoints.createCompanionToken(
        label.trim() ? label.trim() : undefined,
        // "never" is the explicit opt-out: sent as null (api.ts preserves
        // it). A numeric choice is sent as-is; the 90-day default is also
        // the server-side default when the value is omitted entirely.
        expiresDays === "never" ? null : expiresDays ? Number(expiresDays) : undefined,
        scopes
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
    if (revokingId !== null) return;
    revokingId = id;
    error = null;
    try {
      await endpoints.revokeCompanionToken(id);
      confirmRevokeId = null;
      await load();
    } catch (err) {
      error = err instanceof ApiClientError ? err.message : "Could not revoke that token.";
    } finally {
      revokingId = null;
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

  function expiryLabel(tok: CompanionTokenView): string {
    if (tok.expiresAt === null) return "never expires";
    const at = new Date(tok.expiresAt * 1000);
    const expired = tok.expiresAt * 1000 <= Date.now();
    return expired ? `expired ${formatRelative(tok.expiresAt)}` : `expires ${at.toLocaleDateString()}`;
  }
</script>

<section aria-labelledby="companion-heading">
  <h2 id="companion-heading" class="kicker text-accent">TornScope Companion</h2>
  <p class="mt-2 max-w-2xl text-[13px] leading-relaxed text-fg-muted">
    The Companion is a read-only userscript overlay on Torn.com (Item Market, Bazaar, Trade). It shows your
    TornScope reference prices, scores and price targets in context — it never sends, accepts or changes trades,
    and it never sees your Torn API key. Pair it with a token below; tokens grant only the scopes you choose here,
    and can be revoked at any time.
  </p>

  {#if insecureInstance}
    <div class="mt-3 max-w-2xl rounded-tile border border-warning/30 bg-warning/5 p-4 text-[13px] leading-relaxed text-fg-muted" role="alert">
      <span class="font-semibold text-warning">This instance is served over unencrypted HTTP.</span>
      Pairing tokens authenticate to this origin — anyone on the network path can read them in transit.
      Put TornScope behind HTTPS before pairing, or use the Companion's explicit insecure-HTTP override only on networks you fully trust.
    </div>
  {/if}

  <!-- Status -->
  <div class="mt-4 max-w-2xl rounded-tile border border-border bg-bg-raise p-4 text-[13px] leading-relaxed text-fg-muted">
    <p>
      <span class="font-medium text-fg">Instance status:</span>
      {#if disabled}
        disabled (<span class="font-mono">COMPANION_ENABLED=false</span>)
      {:else if loading}
        loading…
      {:else}
        enabled
      {/if}
    </p>
    <p class="mt-1">
      <span class="font-medium text-fg">Userscript offered at this instance:</span>
      {offeredVersion ? `version ${offeredVersion}` : "not reachable right now"}
      · update channel:
      {#if updateChannel === "instance"}
        instance-specific (absolute update/download URLs baked into this instance's install)
      {:else if updateChannel === "unconfigured"}
        <span class="text-warning">not configured on this instance</span> — installs work, but automatic updates will not until the operator sets a canonical
        <span class="font-mono">ORIGIN</span>/<span class="font-mono">APP_BASE_URL</span>
      {:else if updateChannel === "missing-bundle"}
        <span class="text-warning">bundle missing on this instance</span> — the Companion build did not run in this deployment; ask the operator to rebuild/redeploy
      {:else}
        unknown
      {/if}
    </p>
    <p class="mt-1 text-fg-faint">
      TornScope Settings cannot reliably detect whether (or which version of) the Companion is installed in your
      browser — script managers do not report installation back to websites. Check the manager's own dashboard for
      install/update state.
    </p>
  </div>

  {#if disabled}
    <p class="mt-3 rounded-tile border border-border bg-bg-raise p-4 text-[13px] text-fg-muted">
      The TornScope Companion is disabled on this instance (<span class="font-mono">COMPANION_ENABLED=false</span>).
    </p>
  {:else if loading}
    <p class="mt-3 text-[13px] text-fg-muted">Loading pairing tokens…</p>
  {:else}
    <!-- Install -->
    <div class="mt-5 max-w-2xl">
      <h3 class="text-[13px] font-semibold text-fg">Install (once per browser)</h3>
      <ol class="mt-1.5 list-decimal space-y-1 pl-5 text-[13px] leading-relaxed text-fg-muted">
        <li>Install a userscript manager: <span class="font-medium text-fg">Tampermonkey</span>, <span class="font-medium text-fg">Violentmonkey</span>, or <span class="font-medium text-fg">Greasemonkey 4</span>.</li>
        <li>Open the instance-specific install URL (it carries this instance's absolute update/download URLs):
          <span class="mt-1 block break-all font-mono text-xs">
            <a class="text-accent underline" href={INSTALL_PATH} target="_blank" rel="noreferrer">{installUrl}</a>
          </span>
        </li>
        <li>Confirm the install in your manager, then open any Torn.com market page and use the Companion's ⚙ settings to paste the TornScope URL and a pairing token from below.</li>
      </ol>
    </div>

    <!-- Pairing / creation -->
    <div class="mt-5 flex max-w-xl flex-wrap items-center gap-2.5">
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
        <option value="90">Expires in 90 days (default)</option>
        <option value="30">Expires in 30 days</option>
        <option value="365">Expires in 365 days</option>
        <option value="never">Never expires (explicit opt-out)</option>
      </select>
      <select bind:value={scopeChoice} class="input" aria-label="Token scopes">
        <option value="readonly">Read-only (context:read)</option>
        <option value="current">Current Companion (read + watchlist-add)</option>
        <option value="with-player">Current + Player HUD (+ player:read)</option>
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
    <p class="mt-2 max-w-xl text-xs leading-relaxed text-fg-faint">
      Read-only tokens can display all Companion context but cannot add to your watchlist from Torn.com.
      The full option matches the pre-2.15.0 default. Existing tokens keep their current rights unchanged.
    </p>
    <p class="mt-1.5 max-w-xl text-xs leading-relaxed text-fg-faint">
      Tokens expire after <span class="font-medium text-fg-muted">90 days by default</span> — after that, create a
      new token and paste it into the Companion. “Never expires” is an explicit opt-out: a leaked token then
      stays valid until you revoke it below.
    </p>

    {#if error}
      <p role="alert" class="mt-3 rounded-tile border border-negative/30 bg-negative/5 p-3 text-[13px] text-negative">{error}</p>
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
          Paste it into the Companion's ⚙ settings on Torn.com together with this instance's URL ({instanceOrigin}).
          If you lose it, revoke this token and create a new one — the plaintext cannot be recovered.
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
                {:else if tok.expiresAt !== null && tok.expiresAt * 1000 <= Date.now()}
                  <span class="ml-2 rounded-full border border-warning/40 px-2 py-0.5 text-[11px] text-warning">expired</span>
                {/if}
              </p>
              <p class="mt-0.5 text-xs text-fg-faint">
                Created {formatRelative(tok.createdAt)}
                · last used {tok.lastUsedAt === null ? "never" : formatRelative(tok.lastUsedAt)}
                · {expiryLabel(tok)}
                · scopes {tok.scopes.join(", ")}
              </p>
            </div>
            {#if tok.revokedAt === null}
              {#if confirmRevokeId === tok.id}
                <span class="flex items-center gap-2">
                  <button class="btn btn-sm btn-danger" disabled={revokingId !== null} onclick={() => void revoke(tok.id)}>
                    {revokingId === tok.id ? "Revoking…" : "Confirm revoke"}
                  </button>
                  <button class="btn btn-sm" disabled={revokingId !== null} onclick={() => (confirmRevokeId = null)}>Cancel</button>
                </span>
              {:else}
                <button class="btn btn-sm btn-danger" disabled={revokingId !== null} onclick={() => (confirmRevokeId = tok.id)}>Revoke</button>
              {/if}
            {/if}
          </li>
        {/each}
      </ul>
    {/if}

    <!-- Modules -->
    <div class="mt-6 max-w-2xl">
      <h3 class="text-[13px] font-semibold text-fg">Modules</h3>
      <ul class="mt-1.5 space-y-1.5 text-[13px] leading-relaxed text-fg-muted">
        <li>
          <span class="font-medium text-fg">Market</span> — item/bazaar/trade context on Torn.com.
          Needs <span class="font-mono text-xs">context:read</span>; the watchlist-add button also needs
          <span class="font-mono text-xs">watchlist:write</span>. Available now; toggle it in the Companion's ⚙ settings.
        </li>
        <li>
          <span class="font-medium text-fg">Player HUD</span> — energy/nerve/happy/life, cooldowns, travel and
          upcoming timers. Needs <span class="font-mono text-xs">player:read</span> (choose the
          “Current + Player HUD” preset above). Available now; toggle it and its strip in the Companion's ⚙ settings.
        </li>
        <li class="text-fg-faint">
          Travel Assistant, Faction Intelligence and Smart Notifications remain planned for later releases
          (future <span class="font-mono text-xs">faction:read</span> / <span class="font-mono text-xs">notify:read</span> scopes)
          and cannot be granted yet.
        </li>
      </ul>
      <p class="mt-2 text-xs leading-relaxed text-fg-faint">
        Server-side notification preferences live under the Notifications tab; dashboard look-and-feel lives in the
        Companion's own ⚙ settings. They are deliberately not duplicated here.
      </p>
    </div>

    <!-- Troubleshooting -->
    <details class="mt-5 max-w-2xl text-[13px] leading-relaxed text-fg-muted">
      <summary class="cursor-pointer font-medium text-fg">Troubleshooting</summary>
      <ul class="mt-2 list-disc space-y-1 pl-5">
        <li><span class="font-medium text-fg">“Pairing token rejected”</span> — the token was revoked/expired, or belongs to a different TornScope instance. Revoke it here and create a fresh one for this instance.</li>
        <li><span class="font-medium text-fg">Companion says “disabled on this instance”</span> — this instance runs with <span class="font-mono">COMPANION_ENABLED=false</span>; ask the operator to enable it.</li>
        <li><span class="font-medium text-fg">No context on a market page</span> — the page layout may have changed; check the skipped-rows note in the panel, then hard-refresh. TornScope data (not Torn page figures) drives every number shown.</li>
        <li><span class="font-medium text-fg">Updates are not arriving</span> — confirm the script was installed from this instance's install URL above (not a copied file), and that the update channel reports “instance-specific”.</li>
        <li><span class="font-medium text-fg">Wrong instance URL</span> — the ⚙ settings in the panel must point at the TornScope origin where you created the token, over HTTPS (HTTP only with the explicit insecure override).</li>
      </ul>
    </details>
  {/if}
</section>
