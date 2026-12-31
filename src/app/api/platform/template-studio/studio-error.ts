import { NextResponse } from "next/server";
import { StudioServiceError } from "@/lib/playbooks/studio-service";

/** Stable HTTP mapping for Template Studio service refusals. */
export function studioError(err: unknown): NextResponse {
  if (!(err instanceof StudioServiceError)) throw err;
  const status =
    err.code === "not_found"
      ? 404
      : err.code === "version_conflict" || err.code === "already_published"
        ? 409
        : 400;
  return NextResponse.json({ error: err.code, detail: err.detail }, { status });
}
