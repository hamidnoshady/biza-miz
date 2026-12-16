"use client";

/**
 * Switches the workspace chrome between the full-bleed V20 inventory shell
 * (`/accounting/inventory`) and the ordinary V18/V16 shell on client-side
 * navigation.
 *
 * `WorkspaceShell` is a shared layout: when Next navigates between two routes
 * under it, the layout keeps its mounted tree rather than re-rendering on the
 * server. The server still resolves both chrome variants and the pathname
 * here picks the live one, so leaving inventory restores the global shell and
 * opening inventory mounts the V20 shell without a hard reload.
 */
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { isInventoryWorkspacePathname } from "@/lib/inventory-workspace";

export function WorkspaceChromeSwitch({
  initialInventory,
  inventory,
  standard,
}: {
  initialInventory: boolean;
  inventory: React.ReactNode;
  standard: React.ReactNode;
}) {
  const pathname = usePathname();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  // The server-resolved branch is authoritative for SSR/hydration (it came
  // from `x-pathname`, the same header the shell's gates read); live client
  // navigations then follow usePathname().
  const showInventory =
    mounted && pathname ? isInventoryWorkspacePathname(pathname) : initialInventory;
  return <>{showInventory ? inventory : standard}</>;
}
