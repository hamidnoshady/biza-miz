"use client";

/**
 * Switches the workspace chrome between the full-bleed V20 shells
 * (`/accounting/inventory`, `/accounting/products/*`, and the 9 special
 * industry accounting workspaces) and the ordinary V18/V16 shell on
 * client-side navigation.
 *
 * `WorkspaceShell` is a shared layout: when Next navigates between two routes
 * under it, the layout keeps its mounted tree rather than re-rendering on the
 * server. The server still resolves every chrome variant and the pathname
 * here picks the live one, so leaving a V20 screen restores the global shell
 * and opening one mounts its V20 shell without a hard reload.
 */
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { isInventoryWorkspacePathname } from "@/lib/inventory-workspace";
import { isProductsStudioPathname } from "@/lib/products-studio-shell";
import { isSpecialV20Pathname } from "@/lib/special-v20-shell";

export function WorkspaceChromeSwitch({
  initialInventory,
  inventory,
  initialProductsStudio = false,
  productsStudio = null,
  productsStudioEnabled = false,
  initialSpecial = false,
  special = null,
  standard,
}: {
  initialInventory: boolean;
  inventory: React.ReactNode;
  initialProductsStudio?: boolean;
  productsStudio?: React.ReactNode;
  /** Only the trades on the shared products workspace render the V20 studio shell. */
  productsStudioEnabled?: boolean;
  initialSpecial?: boolean;
  special?: React.ReactNode;
  standard: React.ReactNode;
}) {
  const pathname = usePathname();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  // The server-resolved branches are authoritative for SSR/hydration (they
  // came from `x-pathname`, the same header the shell'''s gates read); live
  // client navigations then follow usePathname().
  const live = mounted && pathname ? pathname : null;
  if (live) {
    if (isInventoryWorkspacePathname(live)) return <>{inventory}</>;
    if (productsStudioEnabled && isProductsStudioPathname(live)) return <>{productsStudio}</>;
    if (special && isSpecialV20Pathname(live)) return <>{special}</>;
    return <>{standard}</>;
  }
  if (initialInventory) return <>{inventory}</>;
  if (productsStudioEnabled && initialProductsStudio) return <>{productsStudio}</>;
  if (special && initialSpecial) return <>{special}</>;
  return <>{standard}</>;
}
