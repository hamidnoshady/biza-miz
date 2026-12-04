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

/** Global shell: the top-bar toggle and its state broadcast. */
export const SIDEBAR_TOGGLE_EVENT = "biza:sidebar:toggle";
export const SIDEBAR_STATE_EVENT = "biza:sidebar:state";

/** The page asks the one global dock a question, with optional scope. */
export const AI_ASK_EVENT = "biza:ai:ask";
export const AI_SCOPE_EVENT = "biza:ai:scope";
