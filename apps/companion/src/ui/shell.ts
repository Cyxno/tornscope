/**
 * Companion shell — the persistent, collapsible overlay frame
 * (evolved from the 2.14.3 single-purpose panel).
 *
 * Owns: closed shadow DOM host, header (title/status/settings/collapse),
 * module navigation, content area, the settings view, theme and panel
 * position. Modules render into the content area only; the shell never
 * interprets module data. Collapse + active module + position changes
 * are reported through callbacks so `main` can persist them (settings
 * schema v2) — the state therefore survives page reloads.
 *
 * Graphite Ledger visual language with Paper/Ink variants (unchanged).
 * All server-supplied strings are rendered via textContent.
 */
import { getLastSettingsPersistError, isInsecureHttpUrl, type CompanionSettings, type PanelPosition } from "../core/settings.js";
import { el } from "./widgets.js";
import type { CompanionTheme } from "./theme.js";

const CSS = `
:host { all: initial; }
.ts-root {
  --bg: #1d1c1a; --panel: #262522; --panel2: #2e2c29; --ink: #ece7df;
  --muted: #a49c8f; --line: #403d37; --accent: #2dd4bf; --accent-dim: #134e4a;
  --warn: #f5b454; --bad: #f87171; --good: #34d399;
  font-family: "Inter", system-ui, -apple-system, "Segoe UI", sans-serif;
  color-scheme: dark;
}
.ts-root[data-theme="paper"] {
  --bg: #f7f3ec; --panel: #fffdf8; --panel2: #f1ebdf; --ink: #292620;
  --muted: #756c5e; --line: #ddd3bf; --accent: #0f766e; --accent-dim: #ccfbf1;
  --warn: #b45309; --bad: #b91c1c; --good: #047857;
  color-scheme: light;
}
.ts-root[data-theme="ink"] {
  --bg: #101110; --panel: #171817; --panel2: #1e1f1e; --ink: #e8e6e1;
  --muted: #8f8d87; --line: #2c2d2b; --accent: #2dd4bf; --accent-dim: #134e4a;
}
.ts-panel {
  position: fixed; right: 14px; bottom: 14px; z-index: 2147483000;
  width: min(380px, calc(100vw - 28px)); max-height: min(76vh, 660px);
  display: flex; flex-direction: column;
  background: var(--panel); color: var(--ink);
  border: 1px solid var(--line); border-radius: 12px;
  box-shadow: 0 12px 40px rgba(0,0,0,.45);
  font-size: 13px; line-height: 1.45; overflow: hidden;
}
.ts-panel[data-pos="bottom-left"] { right: auto; left: 14px; }
.ts-panel[data-pos="top-right"] { bottom: auto; top: 14px; }
.ts-panel[data-pos="top-left"] { right: auto; left: 14px; bottom: auto; top: 14px; }
.ts-head {
  display: flex; align-items: center; gap: 8px; padding: 9px 12px;
  background: var(--bg); border-bottom: 1px solid var(--line); cursor: pointer;
  user-select: none;
}
.ts-title { font-weight: 650; letter-spacing: .02em; font-size: 13px; }
.ts-title em { color: var(--accent); font-style: normal; }
.ts-head .spacer { flex: 1; }
.ts-status { width: 8px; height: 8px; border-radius: 999px; background: var(--muted); flex: none; }
.ts-status.ok { background: var(--good); }
.ts-status.bad { background: var(--bad); }
.ts-gear { background: none; border: none; color: var(--muted); cursor: pointer; font-size: 14px; padding: 2px 4px; }
.ts-nav { display: flex; gap: 6px; padding: 7px 12px 0; flex-wrap: wrap; }
.ts-navbtn {
  background: var(--panel2); color: var(--muted); border: 1px solid var(--line);
  border-radius: 999px; padding: 3px 10px; font-size: 12px; cursor: pointer;
}
.ts-navbtn.active { color: var(--ink); border-color: var(--accent); background: var(--accent-dim); }
.ts-body { overflow-y: auto; padding: 10px 12px 12px; }
.ts-hud-strip {
  display: flex; flex-wrap: wrap; gap: 3px 12px; align-items: center;
  padding: 7px 12px; border-bottom: 1px solid var(--line); background: var(--bg);
  font-size: 12px; line-height: 1.4;
}
.ts-hud-item { color: var(--ink); font-variant-numeric: tabular-nums; white-space: nowrap; }
.ts-hud-dim { color: var(--muted); }
.ts-hud-warn { color: var(--warn); }
.ts-hud-bad { color: var(--bad); }
.ts-btn {
  background: var(--panel2); color: var(--ink); border: 1px solid var(--line);
  border-radius: 7px; padding: 3px 9px; font-size: 12px; cursor: pointer;
}
.ts-btn:hover { border-color: var(--accent); }
.ts-btn.primary { background: var(--accent-dim); border-color: var(--accent); color: var(--ink); }
.ts-card { background: var(--panel2); border: 1px solid var(--line); border-radius: 9px; padding: 9px 10px; margin-bottom: 8px; }
.ts-name { font-weight: 650; font-size: 13px; }
.ts-sub { color: var(--muted); font-size: 11px; }
.ts-row { display: flex; justify-content: space-between; gap: 10px; padding: 1.5px 0; }
.ts-row .k { color: var(--muted); }
.ts-row .v { font-variant-numeric: tabular-nums; text-align: right; }
.ts-total { border-top: 1px solid var(--line); margin-top: 5px; padding-top: 5px; font-weight: 650; }
.chip {
  display: inline-block; border-radius: 999px; padding: 1px 8px; font-size: 11px;
  border: 1px solid var(--line); background: var(--bg); margin: 1px 2px 1px 0;
}
.chip.good { border-color: var(--good); color: var(--good); }
.chip.warn { border-color: var(--warn); color: var(--warn); }
.chip.bad { border-color: var(--bad); color: var(--bad); }
.chip.accent { border-color: var(--accent); color: var(--accent); }
.ts-note { color: var(--muted); font-size: 11px; margin-top: 6px; }
.ts-err { color: var(--bad); }
.ts-warn { color: var(--warn); }
.ts-sec { font-weight: 650; margin: 8px 0 4px; font-size: 12px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); }
.ts-table { width: 100%; border-collapse: collapse; font-size: 12px; }
.ts-table td, .ts-table th { padding: 3px 4px; border-bottom: 1px solid var(--line); text-align: right; font-variant-numeric: tabular-nums; }
.ts-table td:first-child, .ts-table th:first-child { text-align: left; }
.ts-table th { color: var(--muted); font-weight: 600; }
.ts-input {
  width: 100%; box-sizing: border-box; background: var(--bg); color: var(--ink);
  border: 1px solid var(--line); border-radius: 7px; padding: 6px 8px; font-size: 12px; margin: 3px 0 8px;
}
.ts-label { font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: .05em; }
.ts-check { display: flex; gap: 7px; align-items: flex-start; margin: 2px 0 8px; font-size: 12px; color: var(--muted); }
.ts-check input { margin-top: 2px; }
.ts-hidden { display: none !important; }
.ts-settings-notice { margin: 0 12px; padding: 7px 10px; border-bottom: 1px solid var(--line); color: var(--bad); }
`;

export interface ShellCallbacks {
  onOpenSettings(): void;
  /** Persist a settings patch; return an error message to show inline, or null on success. */
  onSaveSettings(patch: Partial<CompanionSettings>): Promise<string | null>;
  onTestConnection(): void;
  onUnpair(): Promise<void>;
  onCollapseChange(collapsed: boolean): void;
  onActiveModuleChange(moduleId: string): void;
}

export interface ModuleNavItem {
  id: string;
  title: string;
}

export class CompanionShell {
  private readonly host: HTMLElement;
  private readonly root: HTMLElement;
  private readonly panel: HTMLElement;
  private readonly body: HTMLElement;
  private readonly moduleBody: HTMLElement;
  private readonly settingsBody: HTMLElement;
  private readonly hudStrip: HTMLElement;
  /** Persistent persist-failure strip (AUD-03/H-1): sibling of body, like the HUD strip, so module renders never overwrite it. */
  private readonly settingsNotice: HTMLElement;
  /** Live settings-form error box while the form is open (persist failures land here); null when closed. */
  private settingsErrorBox: HTMLElement | null = null;
  private settingsOpen = false;
  private readonly nav: HTMLElement;
  private readonly statusDot: HTMLElement;
  private readonly toggle: HTMLElement;
  private collapsed = false;
  private destroyed = false;
  private hostObserver: MutationObserver | null = null;
  private callbacks: ShellCallbacks | null = null;
  private navHandler: ((moduleId: string) => void) | null = null;
  private navModules: ModuleNavItem[] = [];
  private settingsModules: { id: string; title: string; enabled: boolean }[] = [];

  constructor() {
    const host = document.createElement("div");
    host.id = "ts-companion-host";
    // Minimal footprint on the page: fixed wrapper ignores pointer events
    // except on the panel itself, so Torn controls underneath stay usable.
    host.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483000;";
    const shadow = host.attachShadow({ mode: "closed" });
    const style = el("style");
    style.textContent = CSS;
    this.root = el("div", "ts-root");
    this.root.setAttribute("data-theme", "graphite");
    this.panel = el("div", "ts-panel");
    this.panel.setAttribute("data-pos", "bottom-right");
    this.panel.style.pointerEvents = "auto";

    const head = el("div", "ts-head");
    const title = el("span", "ts-title");
    const t1 = document.createElement("span");
    t1.textContent = "TornScope ";
    const t2 = document.createElement("em");
    t2.textContent = "Companion";
    title.append(t1, t2);
    this.statusDot = el("span", "ts-status");
    this.statusDot.title = "Pairing status";
    const spacer = el("span", "spacer");
    const gear = el("button", "ts-gear", "⚙");
    gear.title = "Companion settings";
    gear.addEventListener("click", (e) => {
      e.stopPropagation();
      if (this.settingsOpen) {
        this.closeSettings();
      } else {
        this.callbacks?.onOpenSettings();
      }
      // Do not leave the gear focused: a later Space/Enter (page scroll,
      // form interaction) would re-activate it and toggle settings shut.
      gear.blur();
    });
    this.toggle = el("button", "ts-btn", "–");
    this.toggle.title = "Collapse panel";
    this.toggle.addEventListener("click", (e) => {
      e.stopPropagation();
      this.setCollapsed(!this.collapsed, true);
      this.toggle.blur();
    });
    head.append(title, this.statusDot, spacer, gear, this.toggle);
    head.addEventListener("click", () => this.setCollapsed(!this.collapsed, true));

    this.nav = el("div", "ts-nav");
    this.body = el("div", "ts-body");
    // Split content areas (1.8A fix): modules render into moduleBody,
    // the settings form lives in settingsBody. Previously both shared
    // one container, so any module re-render (page mutation → dispatch
    // → fetch → render) destroyed the open settings form mid-typing.
    this.moduleBody = el("div", "ts-module-body");
    this.settingsBody = el("div", "ts-settings-body ts-hidden");
    this.body.append(this.moduleBody, this.settingsBody);
    // Player HUD strip (2.15.1): sibling of body, NEVER inside
    // moduleBody/settingsBody — module and settings renders can
    // therefore never destroy it, and it survives collapse (compact
    // summary) and module switches by construction.
    this.hudStrip = el("div", "ts-hud-strip ts-hidden");
    this.hudStrip.id = "ts-hud-strip";
    // NOTE: deliberately NOT class "ts-err" — module errors use that class
    // inside .ts-body; reusing it here (before body in tree order) would
    // shadow the real error node for querySelector(".ts-err") probes.
    this.settingsNotice = el("div", "ts-note ts-settings-notice ts-hidden");
    this.panel.append(head, this.nav, this.hudStrip, this.settingsNotice, this.body);
    this.root.appendChild(this.panel);
    shadow.append(style, this.root);
    document.documentElement.appendChild(host);
    this.host = host;
    // Host survival: host pages (Torn SPA sections) periodically replace
    // large DOM subtrees; if such a replacement detaches our host node,
    // re-attach the SAME node so panel/settings state and any typed form
    // input survive intact instead of the whole panel vanishing mid-use.
    if (typeof MutationObserver !== "undefined") {
      this.hostObserver = new MutationObserver(() => {
        if (!this.destroyed && !this.host.isConnected) {
          document.documentElement.appendChild(this.host);
        }
      });
      this.hostObserver.observe(document.documentElement, { childList: true });
    }
  }

  setCallbacks(cb: ShellCallbacks): void {
    this.callbacks = cb;
  }

  setTheme(theme: CompanionTheme): void {
    this.root.setAttribute("data-theme", theme);
  }

  setPosition(pos: PanelPosition): void {
    this.panel.setAttribute("data-pos", pos);
  }

  /** Connection dot: ok = paired & validated by last successful call, bad = rejected, neutral = unknown. */
  setStatus(state: "ok" | "bad" | "unknown"): void {
    this.statusDot.className = `ts-status${state === "unknown" ? "" : ` ${state}`}`;
  }

  setModules(items: ModuleNavItem[], activeId: string, onSelect: (moduleId: string) => void): void {
    this.navModules = items;
    this.navHandler = onSelect;
    this.nav.textContent = "";
    this.nav.classList.toggle("ts-hidden", items.length <= 1);
    for (const item of items) {
      const btn = el("button", `ts-navbtn${item.id === activeId ? " active" : ""}`, item.title);
      btn.setAttribute("data-module", item.id);
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.navHandler?.(item.id);
      });
      this.nav.appendChild(btn);
    }
  }

  /** All registered modules (incl. disabled) for the settings toggles. */
  setModuleToggles(modules: { id: string; title: string; enabled: boolean }[]): void {
    this.settingsModules = modules;
  }

  markActiveModule(activeId: string): void {
    for (const btn of Array.from(this.nav.querySelectorAll("button"))) {
      btn.classList.toggle("active", btn.getAttribute("data-module") === activeId);
    }
  }

  isCollapsed(): boolean {
    return this.collapsed;
  }

  setCollapsed(collapsed: boolean, persist = false): void {
    this.collapsed = collapsed;
    this.body.classList.toggle("ts-hidden", collapsed);
    this.nav.classList.toggle("ts-hidden", collapsed);
    this.toggle.textContent = collapsed ? "+" : "–";
    this.toggle.title = collapsed ? "Expand panel" : "Collapse panel";
    if (persist) this.callbacks?.onCollapseChange(collapsed);
  }

  /** Content area access for modules (never touches the settings form). */
  contentEl(): HTMLElement {
    return this.moduleBody;
  }

  /** Player HUD strip element (owned by the HUD module; shell only hosts it). */
  hudStripEl(): HTMLElement {
    return this.hudStrip;
  }

  setHudStripVisible(visible: boolean): void {
    this.hudStrip.classList.toggle("ts-hidden", !visible);
  }

  clearBody(): HTMLElement {
    this.moduleBody.textContent = "";
    return this.moduleBody;
  }

  isSettingsOpen(): boolean {
    return this.settingsOpen;
  }

  /** Hide the settings form and show module content again. */
  closeSettings(): void {
    this.settingsOpen = false;
    // A persist failure shown only inside the (now destroyed) form must
    // not vanish with it: move it to the persistent notice strip.
    if (this.settingsErrorBox && this.settingsErrorBox.textContent) {
      this.settingsNotice.textContent = this.settingsErrorBox.textContent;
      this.settingsNotice.classList.remove("ts-hidden");
    }
    this.settingsErrorBox = null;
    this.settingsBody.textContent = "";
    this.settingsBody.classList.add("ts-hidden");
    this.moduleBody.classList.remove("ts-hidden");
  }

  /**
   * Surface a settings persist failure (AUD-03/H-1) where the user can
   * actually see it: the open form's error box while settings are open,
   * otherwise the persistent notice strip above the panel body (module
   * re-renders never touch it).
   */
  showSettingsError(message: string): void {
    if (this.settingsOpen && this.settingsErrorBox) {
      this.settingsErrorBox.textContent = message;
      this.settingsErrorBox.classList.remove("ts-hidden");
      return;
    }
    this.settingsNotice.textContent = message;
    this.settingsNotice.classList.remove("ts-hidden");
  }

  /** Clear any persist-failure surfacing (called after a successful save). */
  clearSettingsNotice(): void {
    this.settingsNotice.textContent = "";
    this.settingsNotice.classList.add("ts-hidden");
    if (this.settingsErrorBox) {
      this.settingsErrorBox.textContent = "";
      this.settingsErrorBox.classList.add("ts-hidden");
    }
  }

  showLoading(text = "Loading TornScope context…"): void {
    this.clearBody().appendChild(el("div", "ts-sub", text));
  }

  showMessage(text: string, cls = ""): void {
    this.clearBody().appendChild(el("div", cls, text));
  }

  showError(text: string): void {
    this.showMessage(text, "ts-err");
  }

  showSettings(current: CompanionSettings): void {
    // Already open (e.g. GM menu re-invoked): keep the live form and any
    // typed-but-unsaved input instead of rebuilding it from saved values.
    if (this.settingsOpen) {
      this.setCollapsed(false);
      return;
    }
    const b = this.settingsBody;
    b.textContent = "";
    this.settingsOpen = true;
    this.settingsBody.classList.remove("ts-hidden");
    this.moduleBody.classList.add("ts-hidden");
    b.appendChild(el("div", "ts-sec", "Companion settings"));

    const baseLabel = el("label", "ts-label", "TornScope URL");
    const baseInput = el("input", "ts-input") as HTMLInputElement;
    baseInput.placeholder = "https://your-tornscope.example.com";
    baseInput.value = current.apiBase;
    baseInput.type = "url";

    const httpWarn = el("div", "ts-note ts-warn");
    const httpCheckWrap = el("label", "ts-check");
    const httpCheck = el("input") as HTMLInputElement;
    httpCheck.type = "checkbox";
    httpCheck.checked = current.allowInsecureHttp;
    const httpCheckText = el("span", undefined, "Allow insecure HTTP for this instance (not recommended)");
    httpCheckWrap.append(httpCheck, httpCheckText);
    const refreshHttpWarn = (): void => {
      if (!isInsecureHttpUrl(baseInput.value)) {
        httpWarn.textContent = "";
        httpWarn.classList.add("ts-hidden");
        return;
      }
      httpWarn.classList.remove("ts-hidden");
      httpWarn.textContent = httpCheck.checked
        ? "Warning: your pairing token will be sent over unencrypted HTTP. Anyone on the network path can read it."
        : "This URL uses unencrypted HTTP. HTTPS is required unless you explicitly allow insecure HTTP below.";
    };
    baseInput.addEventListener("input", refreshHttpWarn);
    httpCheck.addEventListener("change", refreshHttpWarn);
    refreshHttpWarn();

    const hudStripWrap = el("label", "ts-check");
    const hudStripCheck = el("input") as HTMLInputElement;
    hudStripCheck.type = "checkbox";
    hudStripCheck.checked = current.hudStrip !== false;
    hudStripWrap.append(hudStripCheck, el("span", undefined, "Show Player HUD strip"));

    const hudAlertsWrap = el("label", "ts-check");
    const hudAlertsCheck = el("input") as HTMLInputElement;
    hudAlertsCheck.type = "checkbox";
    hudAlertsCheck.checked = current.hudAlerts === true;
    hudAlertsWrap.append(hudAlertsCheck, el("span", undefined, "Browser notifications for HUD timers (e.g. cooldown ready)"));

    const tokenLabel = el("label", "ts-label", "Pairing token");
    const tokenInput = el("input", "ts-input") as HTMLInputElement;
    tokenInput.placeholder = "tsc_… (from TornScope Settings → TornScope Companion)";
    tokenInput.value = current.token;
    tokenInput.type = "password";
    tokenInput.autocomplete = "off";

    const themeLabel = el("label", "ts-label", "Theme");
    const themeSelect = el("select", "ts-input") as HTMLSelectElement;
    for (const t of ["auto", "graphite", "paper", "ink"]) {
      const opt = document.createElement("option");
      opt.value = t;
      opt.textContent = t;
      if (current.theme === t) opt.selected = true;
      themeSelect.appendChild(opt);
    }

    const posLabel = el("label", "ts-label", "Panel position");
    const posSelect = el("select", "ts-input") as HTMLSelectElement;
    for (const p of ["bottom-right", "bottom-left", "top-right", "top-left"] as const) {
      const opt = document.createElement("option");
      opt.value = p;
      opt.textContent = p;
      if (current.panelPosition === p) opt.selected = true;
      posSelect.appendChild(opt);
    }

    const errorBox = el("div", "ts-note ts-err ts-hidden");
    this.settingsErrorBox = errorBox;
    // A persist failure from before the form opened (e.g. a failed
    // collapse toggle) is shown here immediately (AUD-03/H-1).
    const priorPersistError = getLastSettingsPersistError();
    if (priorPersistError) {
      errorBox.textContent = priorPersistError;
      errorBox.classList.remove("ts-hidden");
    }

    // Module enablement toggles (registered modules only; the registry
    // remains the source of truth, this form edits settings.modules).
    const moduleChecks = new Map<string, HTMLInputElement>();
    const modulesSection: HTMLElement[] = [];
    const toggleSource =
      this.settingsModules.length > 0
        ? this.settingsModules
        : this.navModules.map((m) => ({ ...m, enabled: current.modules[m.id] !== false }));
    if (toggleSource.length > 0) {
      modulesSection.push(el("label", "ts-label", "Modules"));
      for (const mod of toggleSource) {
        const wrap = el("label", "ts-check");
        const input = el("input") as HTMLInputElement;
        input.type = "checkbox";
        input.checked = mod.enabled;
        input.setAttribute("data-module-id", mod.id);
        moduleChecks.set(mod.id, input);
        wrap.append(input, el("span", undefined, mod.title));
        modulesSection.push(wrap);
      }
    }

    const saveBtn = el("button", "ts-btn primary", "Save");
    saveBtn.addEventListener("click", () => {
      void (async () => {
        const modules = { ...current.modules };
        for (const [id, input] of moduleChecks) modules[id] = input.checked;
        const err = await this.callbacks?.onSaveSettings({
          apiBase: baseInput.value,
          token: tokenInput.value,
          theme: themeSelect.value,
          allowInsecureHttp: httpCheck.checked,
          panelPosition: posSelect.value as PanelPosition,
          hudStrip: hudStripCheck.checked,
          hudAlerts: hudAlertsCheck.checked,
          modules,
        });
        if (err) {
          errorBox.textContent = err;
          errorBox.classList.remove("ts-hidden");
        }
      })();
    });
    const testBtn = el("button", "ts-btn", "Test connection");
    testBtn.addEventListener("click", () => this.callbacks?.onTestConnection());
    const unpairBtn = el("button", "ts-btn", "Unpair");
    unpairBtn.title = "Remove the saved instance URL and pairing token from this browser";
    unpairBtn.addEventListener("click", () => void this.callbacks?.onUnpair());
    const closeBtn = el("button", "ts-btn", "Close");
    closeBtn.title = "Close settings and return to the panel content";
    closeBtn.addEventListener("click", () => this.closeSettings());
    const btnRow = el("div");
    btnRow.style.cssText = "display:flex;gap:8px;margin-top:4px;";
    btnRow.append(saveBtn, testBtn, unpairBtn, closeBtn);

    const note = el(
      "div",
      "ts-note",
      "The token is stored only in your userscript manager (never in this page), is revocable in TornScope Settings, and grants the scopes shown there. Your Torn API key is never involved."
    );
    b.append(baseLabel, baseInput, httpWarn, httpCheckWrap, hudStripWrap, hudAlertsWrap, tokenLabel, tokenInput, themeLabel, themeSelect, posLabel, posSelect, ...modulesSection, errorBox, btnRow, note);
    this.setCollapsed(false);
  }

  destroy(): void {
    this.destroyed = true;
    this.hostObserver?.disconnect();
    this.hostObserver = null;
    this.host.remove();
  }
}
