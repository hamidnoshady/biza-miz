"use client";

/**
 * The V10 global assistant mount.
 *
 * One dock instance is mounted by the authenticated shell for every route. It
 * is the same `PersistentTenantAiChat` conversation used by the legacy
 * management page and the side panel of older builds. Pages do not mount their
 * own chat surface; they dispatch `biza:ai:ask` / `biza:ai:scope` when a card
 * or a scope tab has context for the assistant.
 *
 * The legacy `?aiPanel=` deep links still open the full management workspace;
 * they are the one exception because that surface owns management dialogs the
 * dock does not duplicate.
 */

import { usePathname, useSearchParams } from "next/navigation";
import { AiChatHub, type AiChatHubProps } from "@/app/dashboard/ai/ai-chat-hub";
import { GlobalAiDock } from "@/app/dashboard/dashboard-ai-dock";
import { V18AiDock } from "@/app/dashboard/v18/v18-ai-dock";
import { isSiteLocalRoute } from "@/lib/site-routes";
import { useTenantAiIdentityReady } from "./persistent-tenant-ai";
import { AiGuidedTourOverlay } from "./ai-guided-tour-overlay";

interface Props {
  children: React.ReactNode;
  account: string;
  enabled: boolean;
  aiProps: AiChatHubProps;
  hybridSite?: boolean;
  /** The V18 dock keeps the same engine and swaps only its presentation. */
  variant?: "v16" | "v18";
}

export function TenantAssistantFrame({ children, account, enabled, aiProps, hybridSite = false, variant = "v16" }: Props) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const home = pathname === "/dashboard";
  const legacyAssistant = home && searchParams.has("aiPanel");
  const identityReady = useTenantAiIdentityReady(account);
  const showAssistant = enabled && identityReady && (!hybridSite || isSiteLocalRoute(pathname));

  return (
    <>
      <div className="contents">{showAssistant && legacyAssistant ? null : children}</div>
      {showAssistant ? <AiGuidedTourOverlay /> : null}
      {showAssistant && legacyAssistant ? (
        <div className="flex min-h-0 min-w-0 flex-1">
          <AiChatHub {...aiProps} />
        </div>
      ) : null}
      {showAssistant && !legacyAssistant ? (
        variant === "v18" ? <V18AiDock /> : <GlobalAiDock />
      ) : null}
    </>
  );
}
