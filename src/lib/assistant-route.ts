/**
 * Whether a dashboard path is a full-height home surface.
 *
 * Exactly one route owns this layout: `/dashboard`, the unified home. Its
 * canvas scrolls itself and its AI dock is pinned at the viewport's foot, so
 * the dashboard's global chrome (the customizable mobile bottom bar, the
 * padded scroller) stands aside.
 *
 * The assistant's *management* panel is still a drawer over that same page,
 * not a route of its own: the old `/ai` application and its section pages are
 * compatibility redirects to `/dashboard` (see `legacyAssistantTarget` in
 * `app-routes.ts`), so no `/ai/*` path is ever a full-height home surface, and
 * a `?aiPanel=` query never changes the answer either.
 *
 * Keeping the test in one place matters: the sidebar hides the mobile bottom
 * bar here, `DashboardMain` switches to the full-height layout here, and if
 * the two ever disagreed the dock would sit under a bar again.
 */
export function isAssistantSurface(pathname: string): boolean {
  return pathname === "/dashboard";
}
