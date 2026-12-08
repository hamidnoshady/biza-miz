/**
 * The V18 rollout gate.
 *
 * The V18 shell is a new skin over the same routes and services. It ships
 * behind a runtime flag so staging can render it without moving production,
 * and so a future app-by-app migration can keep the old chrome available while
 * the remaining routes are ported.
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
