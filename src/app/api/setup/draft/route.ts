import { NextRequest, NextResponse } from "next/server";
import { withTenantScope, type SessionPayload } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import {
  requireSetupStepForIndustry,
  requireManager,
  isSetupComplete,
} from "@/lib/setup-state";
import { getSetupFieldSchema, appOptionOverrides, type SetupSchemaContext } from "@/lib/setup-fields";
import {
  applySetupDraftPatch,
  deleteSetupDraft,
  getSetupDraft,
} from "@/lib/setup-draft-service";
import { getSetupAppCatalog } from "@/lib/setup-apps-service";
import type { WizardStep } from "@/lib/wizard-steps";

async function schemaContextFor(
  businessId: string,
  step: WizardStep,
): Promise<SetupSchemaContext> {
  if (step !== "apps") return {};
  try {
    const catalog = await getSetupAppCatalog(businessId);
    return { optionOverrides: appOptionOverrides(catalog.cards) };
  } catch {
    return {};
  }
}

async function guardStep(step: string | null): Promise<
  | { ok: true; step: WizardStep; session: SessionPayload }
  | { ok: false; response: NextResponse }
> {
  const guard = await requireManager(PERMISSIONS.settingsManage);
  if (guard.error) return { ok: false, response: guard.error };
  const session = guard.session;
  if (!session) {
    return { ok: false, response: NextResponse.json({ error: "unauthorized" }, { status: 401 }) };
  }
  if (!step || !getSetupFieldSchema(step)) {
    return { ok: false, response: NextResponse.json({ error: "invalid_step" }, { status: 400 }) };
  }
  if (await isSetupComplete(session.businessId)) {
    return {
      ok: false,
      response: NextResponse.json({ error: "setup_complete" }, { status: 409 }),
    };
  }
  const stepError = await requireSetupStepForIndustry(session.businessId, step as WizardStep);
  if (stepError) return { ok: false, response: stepError };
  return { ok: true, step: step as WizardStep, session };
}

export const GET = withTenantScope(async (request: NextRequest) => {
  const url = new URL(request.url);
  const step = url.searchParams.get("step");
  const guarded = await guardStep(step);
  if (!guarded.ok) return guarded.response;
  const draft = await getSetupDraft(guarded.session.businessId, guarded.step);
  return NextResponse.json({ draft });
});

export const PUT = withTenantScope(async (request: NextRequest) => {
  let body: {
    step?: unknown;
    expectedRevision?: unknown;
    patch?: unknown;
    source?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  const guarded = await guardStep(typeof body.step === "string" ? body.step : null);
  if (!guarded.ok) return guarded.response;

  const expectedRevision =
    typeof body.expectedRevision === "number"
      ? body.expectedRevision
      : typeof body.expectedRevision === "string" && /^\d+$/.test(body.expectedRevision)
        ? Number(body.expectedRevision)
        : -1;
  const patch =
    body.patch && typeof body.patch === "object" && !Array.isArray(body.patch)
      ? (body.patch as Record<string, unknown>)
      : null;
  if (!patch || expectedRevision < 0) {
    return NextResponse.json({ error: "invalid_patch" }, { status: 400 });
  }
  // A browser may write manual/upload edits; only the server-owned chat route
  // may stamp an AI patch after schema sanitization.
  const source = body.source === "upload" ? "upload" : "manual";
  const context = await schemaContextFor(guarded.session.businessId, guarded.step);
  const result = await applySetupDraftPatch({
    businessId: guarded.session.businessId,
    step: guarded.step,
    expectedRevision,
    patch,
    source,
    actorUserId: guarded.session.sub,
    context,
  });
  if (!result.ok) {
    if (result.conflict) {
      return NextResponse.json({ error: "draft_conflict", draft: result.draft }, { status: 409 });
    }
    return NextResponse.json({ error: result.error }, { status: result.error === "unknown_step" ? 400 : 400 });
  }
  return NextResponse.json({
    draft: result.draft,
    accepted: result.accepted,
    rejected: result.rejected,
    needsReview: result.needsReview,
  });
});

export const DELETE = withTenantScope(async (request: NextRequest) => {
  const url = new URL(request.url);
  const step = url.searchParams.get("step");
  const guarded = await guardStep(step);
  if (!guarded.ok) return guarded.response;
  await deleteSetupDraft(guarded.session.businessId, guarded.step);
  return NextResponse.json({ ok: true });
});
