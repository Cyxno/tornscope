import type { RequestHandler } from "./$types";
import { env } from "$env/dynamic/private";
import { serveCompanionUserscript } from "$lib/server/companion-userscript";

/**
 * Instance-specific Companion install/update endpoint (2.15.0 / F1).
 * Serves the built userscript with absolute @updateURL/@downloadURL
 * metadata derived from the operator-configured canonical origin
 * (ORIGIN/APP_BASE_URL) — never from the request Host header.
 * `x-tornscope-update-channel` advertises whether absolute update
 * metadata was injected ("instance") or not ("unconfigured").
 */
export const GET: RequestHandler = async () => {
  const res = serveCompanionUserscript({
    ORIGIN: env.ORIGIN,
    APP_BASE_URL: env.APP_BASE_URL,
    TORNSCOPE_COMPANION_BUNDLE_PATH: env.TORNSCOPE_COMPANION_BUNDLE_PATH,
  });
  return new Response(res.body, {
    status: res.status,
    headers: {
      "content-type": res.contentType,
      "cache-control": res.cacheControl,
      "x-content-type-options": "nosniff",
      "x-tornscope-update-channel": res.updateChannel,
    },
  });
};
