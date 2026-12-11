import { redirect } from "@sveltejs/kit";

/**
 * 2.13.3: Live is the default landing experience. The root route
 * permanently redirects to the Live dashboard (/today — the canonical
 * Live URL; its date/weekly report parameters are unchanged).
 *
 * 302 (not 308): a landing-page choice must stay reversible and must not
 * be cached permanently by browsers/intermediaries. Overview remains a
 * first-class page at /overview; every /today deep link, notification
 * click path and the installed PWA's start_url are untouched. Onboarding
 * still takes over from the layout once `me` loads (same behaviour the
 * PWA start_url has always had).
 */
export function load(): never {
  redirect(302, "/today");
}
