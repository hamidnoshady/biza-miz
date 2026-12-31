"use client";

/**
 * #1379 — one dirty-navigation guard per billing tab.
 *
 * The shared `useUnsavedChangesGuard` owns a single active guard for a screen
 * and is built for a screen with one dirty state. Billing tabs mount several
 * editable cards at once, so each card reports its own dirty flag into this
 * small registry; the provider asks the canonical guard once for the union and
 * renders the standard `UnsavedChangesDialog`. No new dialog or navigation
 * mechanism is introduced.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toPersianDigits } from "@/lib/digits";
import {
  UnsavedChangesDialog,
  useUnsavedChangesGuard,
} from "@/components/navigation/unsaved-changes-guard";

type RegisterDirty = (id: string, dirty: boolean) => void;

const DirtyRegistryContext = createContext<RegisterDirty | null>(null);
const DiscardGenerationContext = createContext(0);

export function UnsavedChangesProvider({ children }: { children: ReactNode }) {
  const dirtyIds = useRef(new Set<string>());
  const [dirtyCount, setDirtyCount] = useState(0);
  const [discardGeneration, setDiscardGeneration] = useState(0);

  const register = useCallback((id: string, dirty: boolean) => {
    const had = dirtyIds.current.has(id);
    if (dirty === had) return;
    if (dirty) dirtyIds.current.add(id);
    else dirtyIds.current.delete(id);
    setDirtyCount(dirtyIds.current.size);
  }, []);

  const guard = useUnsavedChangesGuard(dirtyCount > 0, {
    onDiscard: () => {
      dirtyIds.current.clear();
      setDirtyCount(0);
      // A confirmed discard may only clear the form(s) that actually reset;
      // re-reporting lets any other still-dirty form stay tracked after the
      // local discard callback runs (e.g. cancelling one card's edit while
      // another draft on the same tab remains dirty).
      setDiscardGeneration((value) => value + 1);
    },
  });

  return (
    <DirtyRegistryContext.Provider value={register}>
      <DiscardGenerationContext.Provider value={discardGeneration}>
        {children}
      </DiscardGenerationContext.Provider>
      <UnsavedChangesDialog guard={guard}>
        {toPersianDigits(dirtyCount)} فرم در این صفحه تغییرات ذخیره‌نشده دارد. اگر این صفحه یا این تب را ترک کنید، این تغییرات از بین می‌روند.
      </UnsavedChangesDialog>
    </DirtyRegistryContext.Provider>
  );
}

/**
 * Report a form's dirty state to the nearest billing-tab provider. When a card
 * is rendered outside a provider (e.g. a narrow unit test), this is a no-op.
 */
export function useUnsavedForm(dirty: boolean) {
  const register = useContext(DirtyRegistryContext);
  const discardGeneration = useContext(DiscardGenerationContext);
  const id = useId();

  useEffect(() => {
    if (!register) return;
    register(id, dirty);
  }, [register, id, dirty, discardGeneration]);

  useEffect(() => {
    if (!register) return;
    return () => register(id, false);
  }, [register, id]);
}
