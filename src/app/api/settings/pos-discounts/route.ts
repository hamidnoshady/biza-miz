import { NextRequest, NextResponse } from "next/server";
import { requireMember, requirePermission, withTenantScope } from "@/lib/auth";
import { query, withTenantTransaction } from "@/lib/db";
import { PERMISSIONS } from "@/lib/permissions";
import { getSetting, setSetting, SETTING_KEYS } from "@/lib/settings";
import {
  DEFAULT_POS_DISCOUNT_PRESETS,
  normalizePosDiscountPresets,
  parsePosDiscountPresets,
} from "@/lib/pos-discount-presets";

export const dynamic = "force-dynamic";
const KEY = SETTING_KEYS.posDiscountPresets;

export const GET = withTenantScope(async () => {
  const { session, error } = await requireMember();
  if (error) return error;
  const raw = await getSetting<unknown>(session.businessId, KEY);
  return NextResponse.json({
    presets: parsePosDiscountPresets(raw),
    defaultPresets: DEFAULT_POS_DISCOUNT_PRESETS,
  });
});

export const PUT = withTenantScope(async (request: NextRequest) => {
  const { session, error } = await requirePermission(PERMISSIONS.settingsManage);
  if (error) return error;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "invalid_presets" }, { status: 400 });
  }

  const raw = body as Record<string, unknown>;
  const reset = raw.resetToDefaults === true && Object.keys(raw).length === 1;
  if (!reset && Object.keys(raw).some((key) => key !== "presets")) {
    return NextResponse.json({ error: "invalid_presets" }, { status: 400 });
  }

  const normalized = reset
    ? { ok: true as const, presets: DEFAULT_POS_DISCOUNT_PRESETS.map((entry) => ({ ...entry })) }
    : normalizePosDiscountPresets(raw.presets);

  if (!normalized.ok) {
    return NextResponse.json({ error: normalized.error }, { status: 400 });
  }

  try {
    await withTenantTransaction(
      session.businessId,
      async () => {
        const before = parsePosDiscountPresets(await getSetting<unknown>(session.businessId, KEY));
        await setSetting(session.businessId, KEY, { presets: normalized.presets });
        await query(
          `INSERT INTO audit_log (business_id, location_id, user_id, action, entity, entity_id, payload)
           VALUES ($1,$2,$3,'settings.pos_discount_presets.updated','settings',$4,$5::jsonb)`,
          [
            session.businessId,
            session.locationId,
            session.sub,
            KEY,
            JSON.stringify({ before, after: normalized.presets, resetToDefaults: reset }),
          ],
        );
      },
      { locationId: session.locationId ?? undefined, userId: session.sub },
    );
    return NextResponse.json({ ok: true, presets: normalized.presets });
  } catch (caught) {
    console.error("pos discount presets save failed:", caught);
    return NextResponse.json({ error: "settings_save_failed" }, { status: 500 });
  }
});
