import { NextResponse } from "next/server";
import { withTenantScope } from "@/lib/auth";
import { isServiceTemplateId } from "@/lib/product-service-template-input";
import { getServiceTemplate, updateServiceTemplate } from "@/lib/product-service-templates";
import { readServiceTemplateBody, serviceTemplateRouteScope } from "../route-context";

type Context = { params: Promise<{ id: string }> };
const notFound = () => NextResponse.json({ error: "not_found" }, { status: 404 });

export const GET = withTenantScope(async (request: Request, { params }: Context) => {
  const { scope, error } = await serviceTemplateRouteScope(request);
  if (error) return error;
  const { id } = await params;
  if (!isServiceTemplateId(id)) return notFound();
  const template = await getServiceTemplate(scope, id);
  return template ? NextResponse.json({ template }) : notFound();
});

export const PUT = withTenantScope(async (request: Request, { params }: Context) => {
  const { scope, error } = await serviceTemplateRouteScope(request, true);
  if (error) return error;
  const { id } = await params;
  if (!isServiceTemplateId(id)) return notFound();
  const { input, error: validationError } = await readServiceTemplateBody(request);
  if (validationError) return validationError;
  const template = await updateServiceTemplate(scope, id, input);
  return template ? NextResponse.json({ template }) : notFound();
});
