import { NextResponse } from "next/server";
import { TorobShopApiError } from "@/lib/torob/shop-api-client";
import { TorobShopError } from "@/lib/torob/shop-service";
import type { readTorobClickAnalytics } from "@/lib/torob/analytics-service";

const headers = { "Cache-Control": "private, no-store" };

/** Provider errors are widget states, not fabricated empty pages. */
export async function analyticsResponse(read: ReturnType<typeof readTorobClickAnalytics>) {
  try {
    const result = await read;
    const status = result.state === "unavailable" && result.error === "rate_limited" ? 429 : 200;
    return NextResponse.json(result, { status, headers });
  } catch (error) {
    if (error instanceof TorobShopError && error.code === "shop_not_found") {
      return NextResponse.json({ error: "shop_not_found" }, { status: 404, headers });
    }
    if (error instanceof TorobShopApiError && error.code === "invalid_request") {
      return NextResponse.json({ error: "invalid_request" }, { status: 400, headers });
    }
    return NextResponse.json({ error: "unavailable" }, { status: 503, headers });
  }
}
