import { NextResponse } from "next/server";
import { requirePermissions } from "@/lib/auth";
import { getBusinessIndustry } from "@/lib/industry-guard";
import { PERMISSIONS } from "@/lib/permissions";
import { readBoundedJson } from "@/lib/product-attributes";
import { parseServiceTemplateInput } from "@/lib/product-service-template-input";
import { isServiceInvoiceIndustry } from "@/lib/service-invoice";
import { resolveActiveLocation } from "@/lib/setup-state";

export async function serviceTemplateRouteScope(request: Request, write = false) {
  const { session, error } = await requirePermissions(
    PERMISSIONS.ordersView,
    ...(write ? [PERMISSIONS.ordersCreate] : []),
  );
  if (error) return { error };
  const industry = await getBusinessIndustry(session.businessId);
  if (!industry || !isServiceInvoiceIndustry(industry)) {
    return { error: NextResponse.json({ error: "unsupported_industry" }, { status: 403 }) };
  }
  const location = await resolveActiveLocation(session);
  if (!location) return { error: NextResponse.json({ error: "no_location" }, { status: 409 }) };
  const expectedLocation = request.headers.get("x-product-location-id");
  if ((write || expectedLocation !== null) && expectedLocation !== location.id) {
    return { error: NextResponse.json({ error: "branch_changed" }, { status: 409 }) };
  }
  return { scope: { businessId: session.businessId, locationId: location.id, userId: session.sub } };
}

export async function readServiceTemplateBody(request: Request) {
  const json = await readBoundedJson(request, 16 * 1024);
  if (!json.ok) {
    return { error: NextResponse.json({ error: json.error }, { status: json.error === "payload_too_large" ? 413 : 400 }) };
  }
  const parsed = parseServiceTemplateInput(json.value);
  if (!parsed.ok) {
    return { error: NextResponse.json({ error: "validation_failed", message: parsed.message }, { status: 400 }) };
  }
  return { input: parsed.data };
}
