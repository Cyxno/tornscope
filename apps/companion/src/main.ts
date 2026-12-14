/**
 * TornScope Companion — bootstrap (2.15.0 Core).
 *
 * Read-only overlay on Torn.com. This file wires the Core pieces
 * together and nothing else: settings (schema v2) → shell → module
 * registry → lifecycle → dispatch. Feature behavior lives in modules
 * (`modules/market.ts` carries the 2.14.3 Trading Companion). The
 * userscript never clicks Torn controls, never sends or accepts trades,
 * never touches the Torn API, and holds no Torn credential — only the
 * revocable TornScope pairing token in manager storage.
 */
import { createCompanionApi, CompanionApiError } from "./core/api-client.js";
import { EventBus, BusEvents } from "./core/events.js";
import { gmRegisterMenuCommand } from "./core/gm-bridge.js";
import { PageLifecycle } from "./core/lifecycle.js";
import { BrowserNotifier } from "./core/notify.js";
import { ModuleRegistry, type ModuleContext } from "./core/registry.js";
import {
  clearPairing,
  getSettings,
  initSettings,
  isInsecureHttpUrl,
  normalizeApiBase,
  onSettingsPersistError,
  saveSettings,
  saveSettingsSync,
  type CompanionSettings,
} from "./core/settings.js";
import { createMarketModule, type MarketModule } from "./modules/market.js";
import { createPlayerHudModule } from "./modules/player-hud.js";
import { detectPageKind } from "./parsers/parsers.js";
import { CompanionShell } from "./ui/shell.js";
import { resolveTheme } from "./ui/theme.js";

let lifecycle: PageLifecycle | null = null;
let market: MarketModule | null = null;
let shellRef: CompanionShell | null = null;
let registryRef: ModuleRegistry | null = null;
let bootstrapPromise: Promise<void> | null = null;

function describeError(err: unknown): string {
  if (err instanceof CompanionApiError) return err.message;
  return "Something went wrong while loading TornScope context.";
}

export function bootstrap(): Promise<void> {
  if (document.getElementById("ts-companion-host")) return Promise.resolve();
  if (!bootstrapPromise) {
    bootstrapPromise = bootstrapInner().catch((err) => {
      bootstrapPromise = null;
      throw err;
    });
  }
  return bootstrapPromise;
}

async function bootstrapInner(): Promise<void> {
  if (document.getElementById("ts-companion-host")) return;

  const settings = await initSettings();
  const bus = new EventBus();
  const shell = new CompanionShell();
  shellRef = shell;
  const api = createCompanionApi();
  const notify = new BrowserNotifier(() => getSettings().hudAlerts === true);
  const registry = new ModuleRegistry();
  registryRef = registry;

  const ctx: ModuleContext = {
    bus,
    api,
    shell,
    notify,
    settings: () => getSettings(),
    saveSettings: (patch) => saveSettings(patch),
  };

  market = createMarketModule();
  registry.register(market);
  registry.register(createPlayerHudModule());
  await registry.initAll(ctx, settings);

  const dispatch = async (): Promise<void> => {
    const kind = detectPageKind(location.pathname);
    const current = getSettings();
    if (kind === null) {
      shell.showMessage("TornScope Companion: open an item-market, bazaar, or trade page to see context. Use the ⚙ menu (userscript menu) for settings.");
    }
    await registry.dispatch(ctx, current, { kind, force: false });
    bus.emit(BusEvents.pageDispatched, { kind });
  };

  const activeModuleId = registry.get(settings.activeModule) ? settings.activeModule : "market";
  shell.setTheme(resolveTheme(settings.theme));
  shell.setPosition(settings.panelPosition);
  shell.setModules(
    registry.enabled(settings).map((m) => ({ id: m.id, title: m.title })),
    activeModuleId,
    (moduleId) => {
      saveSettingsSync({ activeModule: moduleId });
      shell.markActiveModule(moduleId);
      bus.emit(BusEvents.moduleStateChanged, { moduleId });
      void dispatch();
    }
  );
  shell.setModuleToggles(registry.all().map((m) => ({ id: m.id, title: m.title, enabled: settings.modules[m.id] !== false })));
  shell.setCollapsed(settings.collapsed);
  if (settings.token && normalizeApiBase(settings.apiBase, { allowInsecureHttp: settings.allowInsecureHttp })) {
    shell.setStatus("unknown"); // paired on paper; validated on first successful call
  }

  shell.setCallbacks({
    onOpenSettings: () => {
      shell.showSettings(getSettings());
    },
    onSaveSettings: async (patch) => {
      const next: CompanionSettings = { ...getSettings(), ...patch };
      if (next.apiBase.trim() && !normalizeApiBase(next.apiBase, { allowInsecureHttp: next.allowInsecureHttp })) {
        return isInsecureHttpUrl(next.apiBase)
          ? "This instance URL uses unencrypted HTTP. Tick “Allow insecure HTTP” only if you understand the pairing token will travel unencrypted — HTTPS is strongly recommended."
          : "That does not look like a valid TornScope URL. Use the https:// origin where you opened TornScope Settings.";
      }
      try {
        await saveSettings(patch);
      } catch {
        return "Could not save to your userscript manager's storage — nothing was changed. Try again, or check the manager is not in a broken state.";
      }
      // Success: clear any earlier persist-failure surfacing before
      // closeSettings() below could transfer a stale form error to the
      // persistent notice strip.
      shell.clearSettingsNotice();
      shell.setTheme(resolveTheme(next.theme));
      shell.setPosition(next.panelPosition);
      shell.setStatus("unknown");
      // Refresh module navigation + toggles in case enablement changed.
      shell.setModuleToggles(registry.all().map((m) => ({ id: m.id, title: m.title, enabled: getSettings().modules[m.id] !== false })));
      shell.setModules(
        registry.enabled(getSettings()).map((m) => ({ id: m.id, title: m.title })),
        getSettings().activeModule,
        (moduleId) => {
          saveSettingsSync({ activeModule: moduleId });
          shell.markActiveModule(moduleId);
          bus.emit(BusEvents.moduleStateChanged, { moduleId });
          void dispatch();
        }
      );
      bus.emit(BusEvents.settingsSaved, { settings: getSettings() });
      // Close the form back to module content first (1.8A: module
      // renders must never destroy an open form; results belong in the
      // module area). Message FIRST, then the modules' forced refresh
      // overwrites it with fresh content (review blocker: the reverse
      // stranded the panel on "Saved…" because dispatch deduplicated).
      shell.closeSettings();
      shell.showMessage("Saved. Reloading context…", "ts-note");
      await registry.notifySettingsSaved(ctx, getSettings());
      return null;
    },
    onTestConnection: () => {
      shell.closeSettings();
      void (async () => {
        shell.showLoading();
        try {
          await api.fetchItemContexts(getSettings(), [1]);
          shell.setStatus("ok");
          shell.showMessage("Connection OK — token accepted by your TornScope instance.", "ts-note");
        } catch (err) {
          if (err instanceof CompanionApiError && err.kind === "unauthorized") shell.setStatus("bad");
          shell.showError(describeError(err));
        }
      })();
    },
    onUnpair: async () => {
      try {
        await clearPairing();
      } catch {
        // Keep the form open and say so in it — an unpair that failed in
        // manager storage must not look like it removed the pairing.
        shell.showSettingsError(
          "Could not remove your saved pairing from your userscript manager's storage — nothing was changed. Try again, or check the manager is not in a broken state."
        );
        return;
      }
      shell.closeSettings();
      shell.setStatus("unknown");
      shell.showMessage("Unpaired — saved TornScope URL and pairing token were removed from this browser. Re-pair any time via ⚙.", "ts-note");
      void dispatch();
    },
    onCollapseChange: (collapsed) => {
      saveSettingsSync({ collapsed });
    },
    onActiveModuleChange: (moduleId) => {
      saveSettingsSync({ activeModule: moduleId });
    },
  });

  // Persist failures from the synchronous UI path (collapse/active-module
  // toggles) land in the settings UI instead of being swallowed (AUD-03/H-1);
  // a later successful persist clears the notice again.
  onSettingsPersistError((message) => {
    if (message) shell.showSettingsError(message);
    else shell.clearSettingsNotice();
  });

  gmRegisterMenuCommand("TornScope Companion — settings", () => shell.showSettings(getSettings()));
  gmRegisterMenuCommand("TornScope Companion — refresh", () => {
    void market?.refreshForced(ctx);
  });

  lifecycle = new PageLifecycle({
    onMutate: () => void dispatch(),
    onNavigate: () => void dispatch(),
  });
  await lifecycle.start();
  void dispatch();
}

/** Teardown hook (tests/future embedding): stops observing, destroys modules and removes the panel host. */
export function teardownCompanion(): void {
  lifecycle?.destroy();
  lifecycle = null;
  registryRef?.destroyAll();
  registryRef = null;
  market = null;
  shellRef?.destroy();
  shellRef = null;
  bootstrapPromise = null;
}

void bootstrap().catch(() => {
  /* bootstrap must never break the host page */
});
