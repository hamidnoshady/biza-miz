"use client";

/**
 * The bridge between the full-bleed V20 inventory shell's sidebar and the
 * inventory manager it wraps.
 *
 * The sidebar is the only section switcher (approved V20 review round 2), and
 * it lives in the shell above the page's own client tree, so the active tab
 * and the section change have to travel through context. The hook keeps a
 * local fallback so a manager rendered on its own (tests, previews) still
 * behaves the same without the shell.
 */
import { createContext, useContext, useState } from "react";

export interface InventoryShellContextValue {
  tab: string;
  setTab: (key: string) => void;
}

export const InventoryShellContext = createContext<InventoryShellContextValue | null>(null);

export function useInventoryWorkspaceTab<T extends string>(
  fallback: T,
): [T, (key: T) => void] {
  const shell = useContext(InventoryShellContext);
  const [local, setLocal] = useState<T>(fallback);
  if (shell) {
    return [shell.tab as T, (key: T) => shell.setTab(key)];
  }
  return [local, setLocal];
}
