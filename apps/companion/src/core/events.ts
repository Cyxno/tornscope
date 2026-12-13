/**
 * Internal event bus (2.15.0 Core). Modules communicate through this
 * instead of reaching into each other or the DOM. Listener failures are
 * isolated: one throwing subscriber never breaks the emitter or others.
 */

export type EventHandler<T = unknown> = (payload: T) => void;

export class EventBus {
  private readonly handlers = new Map<string, Set<EventHandler>>();

  on<T>(event: string, handler: EventHandler<T>): () => void {
    let set = this.handlers.get(event);
    if (!set) {
      set = new Set();
      this.handlers.set(event, set);
    }
    set.add(handler as EventHandler);
    return () => {
      set.delete(handler as EventHandler);
    };
  }

  emit<T>(event: string, payload?: T): void {
    const set = this.handlers.get(event);
    if (!set) return;
    for (const handler of [...set]) {
      try {
        handler(payload);
      } catch {
        /* subscriber isolation — see module doc */
      }
    }
  }
}

/** Well-known bus topics (payloads documented at emit sites). */
export const BusEvents = {
  settingsSaved: "settings:saved",
  pageDispatched: "page:dispatched",
  moduleStateChanged: "module:state-changed",
} as const;
