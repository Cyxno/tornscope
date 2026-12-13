/**
 * Module registry (2.15.0 Core). A Companion module is an independent
 * feature unit with a unique id, required token scopes (informational
 * in the UI; enforcement always happens server-side), the page kinds it
 * cares about, and a small lifecycle. Modules fail independently: every
 * registry invocation is catch-isolated so one broken module can never
 * take down the shell, other modules, or the host Torn.com page.
 */
import type { CompanionApi } from "./api-client.js";
import type { EventBus } from "./events.js";
import type { BrowserNotifier } from "./notify.js";
import type { CompanionSettings } from "./settings.js";
import type { CompanionPageKind } from "../parsers/parsers.js";
import type { CompanionShell } from "../ui/shell.js";

export interface ModuleContext {
  readonly bus: EventBus;
  readonly api: CompanionApi;
  readonly shell: CompanionShell;
  readonly notify: BrowserNotifier;
  /** Fresh settings snapshot (post initSettings). */
  settings(): CompanionSettings;
  /** Persist a settings patch (validated by the shell save path where relevant). */
  saveSettings(patch: Partial<CompanionSettings>): Promise<CompanionSettings>;
}

export interface PageDispatchInfo {
  kind: CompanionPageKind | null;
  force: boolean;
}

export interface CompanionModule {
  readonly id: string;
  readonly title: string;
  /** Token scopes this module needs (display/enablement in 2.15.0; server enforces). */
  readonly requiredScopes: readonly string[];
  /** Page kinds that trigger onPage; empty = run on every dispatched page. */
  readonly pageKinds: readonly CompanionPageKind[];
  enabledByDefault?: boolean;
  init(ctx: ModuleContext): void | Promise<void>;
  onPage(ctx: ModuleContext, page: PageDispatchInfo): void | Promise<void>;
  onSettingsSaved?(ctx: ModuleContext): void | Promise<void>;
  destroy(): void;
}

export class ModuleRegistry {
  private readonly modules = new Map<string, CompanionModule>();

  register(module: CompanionModule): void {
    if (this.modules.has(module.id)) throw new Error(`Duplicate companion module id: ${module.id}`);
    this.modules.set(module.id, module);
  }

  get(id: string): CompanionModule | undefined {
    return this.modules.get(id);
  }

  all(): CompanionModule[] {
    return [...this.modules.values()];
  }

  /** Modules the user has not disabled (settings.modules[id] === false disables). */
  enabled(settings: CompanionSettings): CompanionModule[] {
    return this.all().filter((m) => settings.modules[m.id] !== false);
  }

  async initAll(ctx: ModuleContext, settings: CompanionSettings): Promise<void> {
    for (const m of this.enabled(settings)) {
      try {
        await m.init(ctx);
      } catch {
        /* module isolation */
      }
    }
  }

  /** Dispatch a page event to relevant enabled modules. Never throws. */
  async dispatch(ctx: ModuleContext, settings: CompanionSettings, page: PageDispatchInfo): Promise<void> {
    for (const m of this.enabled(settings)) {
      if (m.pageKinds.length > 0 && (page.kind === null || !m.pageKinds.includes(page.kind))) continue;
      try {
        await m.onPage(ctx, page);
      } catch {
        /* module isolation — lifecycle keeps running for other modules/pages */
      }
    }
  }

  async notifySettingsSaved(ctx: ModuleContext, settings: CompanionSettings): Promise<void> {
    for (const m of this.enabled(settings)) {
      try {
        await m.onSettingsSaved?.(ctx);
      } catch {
        /* module isolation */
      }
    }
  }

  destroyAll(): void {
    for (const m of this.all()) {
      try {
        m.destroy();
      } catch {
        /* teardown isolation */
      }
    }
  }
}
