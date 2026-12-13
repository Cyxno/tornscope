/**
 * Browser-notification presentation (Core plumbing, grows no feed in
 * 2.15.0 — Smart Notifications data arrives in 2.16.0). This wrapper
 * only ever *presents* a title/body a module/supplied trigger already
 * produced; it never polls, fetches or decides triggers server-side.
 * No-ops silently when permission is absent or the user disabled it.
 */

export class BrowserNotifier {
  constructor(private readonly enabled: () => boolean) {}

  /** Current browser permission state ("granted" | "denied" | "default" | "unsupported"). */
  permission(): NotificationPermission | "unsupported" {
    try {
      const n = (globalThis as { Notification?: typeof Notification }).Notification;
      return n ? n.permission : "unsupported";
    } catch {
      return "unsupported";
    }
  }

  show(title: string, body: string): void {
    if (!this.enabled()) return;
    try {
      const n = (globalThis as { Notification?: typeof Notification }).Notification;
      if (n && n.permission === "granted") {
        new n(title, { body });
      }
    } catch {
      /* presentation must never break the page/module */
    }
  }
}
