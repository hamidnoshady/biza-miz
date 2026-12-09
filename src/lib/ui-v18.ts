/**
 * The V18/V19 rollout gate.
 *
 * The shell is a new skin over the same routes and services. It ships behind a
 * runtime flag so staging can render it without moving production. When the
 * flag is on it is the one global shell: the dashboard, every app route and
 * the shared workspace/settings pages all draw the same rail, topbar,
 * command palette, notifications and assistant mount.
 *
 * `UI_V18=1` is read on the server only. Client components receive the choice
 * as a prop, which keeps the flag out of the browser bundle and prevents a
 * hydration mismatch (a client-only env check would render one skin on the
 * server and the other after hydration).
 */
export function uiV18Enabled(): boolean {
  return process.env.UI_V18 === "1";
}

/** Topbar search → the one command palette. */
export const V18_SEARCH_EVENT = "biza:v18:search";

/** A page header / dashboard action asks the dock for a specific question. */
export const V18_AI_ASK_EVENT = "biza:v18:ai-ask";
