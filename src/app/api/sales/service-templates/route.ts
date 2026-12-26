import { NextResponse } from "next/server";
import { withTenantScope } from "@/lib/auth";
import { createServiceTemplate, listServiceTemplates } from "@/lib/product-service-templates";
import { readServiceTemplateBody, serviceTemplateRouteScope } from "./route-context";

export const GET = withTenantScope(async (request: Request) => {
  const { scope, error } = await serviceTemplateRouteScope(request);
  if (error) return error;
  return NextResponse.json({ templates: await listServiceTemplates(scope) });
});

export const POST = withTenantScope(async (request: Request) => {
  const { scope, error } = await serviceTemplateRouteScope(request, true);
  if (error) return error;
  const { input, error: validationError } = await readServiceTemplateBody(request);
  if (validationError) return validationError;
  const template = await createServiceTemplate(scope, input);
  return NextResponse.json({ template }, { status: 201 });
});
