"use client";

import { useEffect, useState } from "react";

// Keep printer dependencies out of the shared shell’s eager client graph
// (desktop manifest budget). A station can receive tickets on any page.
export function KitchenDispatchAgentLoader({ enabled }: { enabled: boolean }) {
  const [Agent, setAgent] = useState<typeof import("./kitchen-dispatch-agent").KitchenDispatchAgent | null>(null);

  useEffect(() => {
    if (!enabled || Agent) return;
    let stopped = false;
    let retry: number | undefined;
    let delay = 5_000;

    // A rejected next/dynamic import throws during render, taking the entire
    // workspace down with this background worker. Retry outside render instead.
    async function load() {
      try {
        const { KitchenDispatchAgent } = await import("./kitchen-dispatch-agent");
        if (!stopped) setAgent(() => KitchenDispatchAgent);
      } catch (cause) {
        if (stopped) return;
        console.warn("Kitchen dispatch worker failed to load; retrying", cause);
        retry = window.setTimeout(load, delay);
        delay = Math.min(delay * 2, 60_000);
      }
    }
    void load();
    return () => {
      stopped = true;
      window.clearTimeout(retry);
    };
  }, [enabled, Agent]);

  return enabled && Agent ? <Agent enabled /> : null;
}
