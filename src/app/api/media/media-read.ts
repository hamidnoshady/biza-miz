import { NextRequest, NextResponse } from "next/server";
import {
  readMediaObject,
  type ExtendedMediaStorageConfig,
  type MediaAssetRecord,
} from "@/lib/media-service";
import { logMediaFailure, mediaFailureBody, mediaRequestId } from "@/lib/media-errors";

/**
 * Read a tenant-owned media object for a route that must distinguish "no such
 * asset" (404) from "the object store / spool failed" (a classified, localized
 * failure with a support reference) — never swallow a storage error as null.
 */
export async function readMediaForRoute(input: {
  businessId: string;
  assetId: string;
  config: ExtendedMediaStorageConfig;
  operation: string;
  request: NextRequest;
}): Promise<{ stored: { asset: MediaAssetRecord; bytes: Buffer } | null } | { response: NextResponse }> {
  try {
    const stored = await readMediaObject(input.businessId, input.assetId, input.config);
    return { stored };
  } catch (error) {
    const requestId = mediaRequestId(input.request.headers.get("x-request-id"));
    const failure = logMediaFailure(error, {
      operation: input.operation,
      scope: "tenant",
      requestId,
      businessId: input.businessId,
    });
    const response = NextResponse.json(mediaFailureBody(failure, requestId), {
      status: failure.status,
      headers: failure.retryable ? { "retry-after": "5" } : undefined,
    });
    response.headers.set("x-request-id", requestId);
    return { response };
  }
}
