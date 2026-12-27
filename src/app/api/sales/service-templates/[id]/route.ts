import { NextResponse } from "next/server";
import { requirePermissions, withTenantScope } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { isServiceTemplateId } from "@/lib/product-service-template-input";
import { getServiceTemplate, updateServiceTemplate } from "@/lib/product-service-templates";
import { readServiceTemplateBody, serviceTemplateRouteScope } from "../route-context";

type Context = { params: Promise<{ id: string }> };
const notFound = () => NextResponse.json({ error: "not_found" }, { status: 404 });

export const GET = withTenantScope(async (request: Request, { params }: Context) => {
  const { session, error } = await requirePermissions(PERMISSIONS.ordersView);
  if (error) return error;
  const { scope, error: scopeError } = await serviceTemplateRouteScope(request, session);
  if (scopeError) return scopeError;
  const { id } = await params;
  if (!isServiceTemplateId(id)) return notFound();
  const template = await getServiceTemplate(scope, id);
  return template ? NextResponse.json({ template }) : notFound();
});

export const PUT = withTenantScope(async (request: Request, { params }: Context) => {
  const { session, error } = await requirePermissions(PERMISSIONS.ordersView, PERMISSIONS.ordersCreate);
  if (error) return error;
  const { scope, error: scopeError } = await serviceTemplateRouteScope(request, session, true);
  if (scopeError) return scopeError;
  const { id } = await params;
  if (!isServiceTemplateId(id)) return notFound();
  const { input, error: validationError } = await readServiceTemplateBody(request);
  if (validationError) return validationError;
  const template = await updateServiceTemplate(scope, id, input);
  return template ? NextResponse.json({ template }) : notFound();
});
