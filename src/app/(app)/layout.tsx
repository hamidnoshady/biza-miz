import { WorkspaceShell } from "../dashboard/workspace-shell";
// The V18/V19 shell is global, so its token stylesheet must ship with this
// route group too — `/dashboard` has its own layout and its own import.
import "../dashboard/v18/tokens.css";

/**
 * The platform's public app URLs — `/accounting`, `/growth`, `/crm`,
 * `/websites` — plus shared platform areas such as `/workspace` and `/settings`,
 * and the workspace's own pages
 * (`/media`, `/knowledge`, `/support`), plus the compatibility redirects for
 * the retired `/overview` and `/ai` applications.
 *
 * A route group (the `(app)` folder contributes no path segment), so each app
 * owns a top-level URL of its own while sharing the one workspace chrome with
 * `/dashboard` (now the only page left under that prefix). Nothing is
 * rewritten: the address bar, the server's route resolution and the client
 * router all agree on the same pathname, which is what the previous
 * middleware rewrite could not guarantee.
 */
export default function AppRoutesLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <WorkspaceShell>{children}</WorkspaceShell>;
}
