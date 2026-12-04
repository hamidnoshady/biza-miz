/**
 * The small, typed event vocabulary between the dashboard shell and its dock.
 *
 * The sidebar and top bar are outside the dashboard page's React tree, so they
 * cannot call the dock's setState directly. A DOM event is the smallest
 * coupling that keeps one conversation/one customization surface while still
 * letting a shell control open it.
 */
export const DASHBOARD_FOCUS_EVENT = "biza:dashboard:focus";
export const DASHBOARD_HISTORY_EVENT = "biza:dashboard:history";
export const DASHBOARD_CUSTOMIZE_EVENT = "biza:dashboard:customize";
