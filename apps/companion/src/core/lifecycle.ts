/**
 * Page lifecycle (2.15.0 Core, F5-hardened). Owns every host-page
 * observation mechanism in one place:
 *  - waits for <body> before observing (a null body must never kill
 *    bootstrap — the 2.14.3 code dereferenced it unguarded);
 *  - MutationObserver on the body (childList/subtree, as before),
 *    plus a childList observer on <html> watching the body's IDENTITY
 *    (AUD-34/H-2): if the host page replaces the <body> element itself
 *    (the destructive documentElement.innerHTML-swap variant), the body
 *    observer is retargeted onto the new node instead of watching a
 *    detached subtree forever — dispatch survives the swap;
 *  - hashchange + popstate listeners;
 *  - pushState/replaceState wrapping for SPA path changes without
 *    hash/popstate signals (restored on destroy);
 *  - a single debounce point so mutation bursts become one dispatch.
 *
 * Content-level deduplication (page signatures) deliberately lives in
 * the modules (market), not here — the lifecycle only answers the
 * question "did something relevant change?". Environment access is
 * injectable so the whole lifecycle is unit-testable without a browser.
 */

export interface LifecycleEnv {
  document: Document;
  window: Window & typeof globalThis;
  MutationObserver: typeof MutationObserver;
}

export interface LifecycleCallbacks {
  onMutate(): void;
  onNavigate(): void;
}

const DEFAULT_DEBOUNCE_MS = 400;

function defaultEnv(): LifecycleEnv {
  return { document, window: window as Window & typeof globalThis, MutationObserver };
}

export class PageLifecycle {
  private observer: MutationObserver | null = null;
  private rootObserver: MutationObserver | null = null;
  private watchedBody: HTMLElement | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private navigateTimer: ReturnType<typeof setTimeout> | null = null;
  private bodyPollTimer: ReturnType<typeof setInterval> | null = null;
  private started = false;
  private destroyed = false;
  private patchedByMe = false;
  private originalPushState: History["pushState"] | null = null;
  private originalReplaceState: History["replaceState"] | null = null;

  constructor(
    private readonly callbacks: LifecycleCallbacks,
    private readonly env: LifecycleEnv = defaultEnv(),
    private readonly debounceMs: number = DEFAULT_DEBOUNCE_MS
  ) {}

  private scheduleMutate = (): void => {
    if (this.destroyed) return;
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      try {
        this.callbacks.onMutate();
      } catch {
        /* lifecycle isolation */
      }
    }, this.debounceMs);
  };

  private handleNavigate = (): void => {
    if (this.destroyed) return;
    // Debounced like mutations: Torn SPA code may call replaceState in
    // bursts; one coalesced dispatch per burst (review fix).
    if (this.navigateTimer) clearTimeout(this.navigateTimer);
    this.navigateTimer = setTimeout(() => {
      this.navigateTimer = null;
      if (this.destroyed) return;
      try {
        this.callbacks.onNavigate();
      } catch {
        /* lifecycle isolation */
      }
    }, Math.min(this.debounceMs, 150));
  };

  private attachBodyObserver(body: HTMLElement): void {
    const { MutationObserver: MO } = this.env;
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
    this.observer = new MO(this.scheduleMutate);
    this.observer.observe(body, { childList: true, subtree: true });
    this.watchedBody = body;
  }

  /**
   * Body-identity watch (AUD-34/H-2): a childList observer on <html>
   * notices when the <body> ELEMENT is replaced (e.g. a
   * documentElement.innerHTML swap) and retargets the body observer
   * onto the new node. Without this the observer watches a detached
   * subtree forever and page dispatch dies silently while the panel
   * (whose host survives via its own <html> observer) looks fine.
   */
  private ensureRootObserver(): void {
    if (this.rootObserver || this.destroyed) return;
    const docEl = this.env.document.documentElement as HTMLElement | null;
    if (!docEl) return;
    const { MutationObserver: MO } = this.env;
    this.rootObserver = new MO(() => this.retargetIfBodyChanged());
    this.rootObserver.observe(docEl, { childList: true });
  }

  private retargetIfBodyChanged(): void {
    if (this.destroyed || !this.started) return;
    const current = this.env.document.body as HTMLElement | null;
    if (current === this.watchedBody) return;
    if (current) {
      this.attachBodyObserver(current);
      this.scheduleMutate(); // the swap itself is page change: dispatch now
    } else {
      // Body-less gap mid-swap: drop the dead body, keep watching <html>
      // so the next body that appears gets observed.
      if (this.observer) {
        this.observer.disconnect();
        this.observer = null;
      }
      this.watchedBody = null;
    }
  }

  private attachToBody(body: HTMLElement): void {
    const { window: win } = this.env;
    this.attachBodyObserver(body);
    this.ensureRootObserver();
    win.addEventListener("hashchange", this.handleNavigate);
    win.addEventListener("popstate", this.handleNavigate);
    this.patchHistory();
    this.started = true;
  }

  private patchHistory(): void {
    const { window: win } = this.env;
    const history = win.history;
    if (!history || typeof history.pushState !== "function") return;
    if ((history as unknown as { __tsCompanionPatched?: boolean }).__tsCompanionPatched) return;
    this.originalPushState = history.pushState;
    this.originalReplaceState = history.replaceState;
    const origPush = history.pushState.bind(history) as History["pushState"];
    const origReplace = history.replaceState.bind(history) as History["replaceState"];
    history.pushState = (...args: Parameters<History["pushState"]>): void => {
      origPush(...args);
      this.handleNavigate();
    };
    history.replaceState = (...args: Parameters<History["replaceState"]>): void => {
      origReplace(...args);
      this.handleNavigate();
    };
    (history as unknown as { __tsCompanionPatched?: boolean }).__tsCompanionPatched = true;
    this.patchedByMe = true;
  }

  private restoreHistory(): void {
    if (!this.patchedByMe) return; // never clobber another instance's wrapper
    const history = this.env.window.history;
    if (!history) return;
    if (this.originalPushState) history.pushState = this.originalPushState;
    if (this.originalReplaceState) history.replaceState = this.originalReplaceState;
    delete (history as unknown as { __tsCompanionPatched?: boolean }).__tsCompanionPatched;
    this.originalPushState = null;
    this.originalReplaceState = null;
    this.patchedByMe = false;
  }

  /**
   * Start observing. Resolves once attached to <body>; if no body ever
   * appears (defensive bound), resolves without attaching instead of
   * hanging bootstrap forever.
   */
  async start(): Promise<void> {
    if (this.started || this.destroyed) return;
    const body = this.env.document.body as HTMLElement | null;
    if (body) {
      this.attachToBody(body);
      return;
    }
    await new Promise<void>((resolve) => {
      let attempts = 0;
      this.bodyPollTimer = setInterval(() => {
        attempts += 1;
        const found = this.env.document.body as HTMLElement | null;
        if (found) {
          if (this.bodyPollTimer) clearInterval(this.bodyPollTimer);
          this.bodyPollTimer = null;
          if (!this.destroyed) this.attachToBody(found);
          resolve();
        } else if (attempts >= 100 || this.destroyed) {
          // ~5 s bound (100 × 50 ms): delayed-DOM pages still boot late;
          // a permanently body-less document degrades to no lifecycle.
          if (this.bodyPollTimer) clearInterval(this.bodyPollTimer);
          this.bodyPollTimer = null;
          resolve();
        }
      }, 50);
    });
  }

  destroy(): void {
    this.destroyed = true;
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
    if (this.rootObserver) {
      this.rootObserver.disconnect();
      this.rootObserver = null;
    }
    this.watchedBody = null;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.navigateTimer) {
      clearTimeout(this.navigateTimer);
      this.navigateTimer = null;
    }
    if (this.bodyPollTimer) {
      clearInterval(this.bodyPollTimer);
      this.bodyPollTimer = null;
    }
    const win = this.env.window;
    try {
      win.removeEventListener("hashchange", this.handleNavigate);
      win.removeEventListener("popstate", this.handleNavigate);
    } catch {
      /* teardown best-effort */
    }
    this.restoreHistory();
    this.started = false;
  }
}
