import { NextResponse } from "next/server";
import { requirePermissions, withTenantScope } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { createServiceTemplate, listServiceTemplates } from "@/lib/product-service-templates";
import { readServiceTemplateBody, serviceTemplateRouteScope } from "./route-context";

export const GET = withTenantScope(async (request: Request) => {
  const { session, error } = await requirePermissions(PERMISSIONS.ordersView);
  if (error) return error;
  const { scope, error: scopeError } = await serviceTemplateRouteScope(request, session);
  if (scopeError) return scopeError;
  return NextResponse.json({ templates: await listServiceTemplates(scope) });
});

export const POST = withTenantScope(async (request: Request) => {
  const { session, error } = await requirePermissions(PERMISSIONS.ordersView, PERMISSIONS.ordersCreate);
  if (error) return error;
  const { scope, error: scopeError } = await serviceTemplateRouteScope(request, session, true);
  if (scopeError) return scopeError;
  const { input, error: validationError } = await readServiceTemplateBody(request);
  if (validationError) return validationError;
  const template = await createServiceTemplate(scope, input);
  return NextResponse.json({ template }, { status: 201 });
});
