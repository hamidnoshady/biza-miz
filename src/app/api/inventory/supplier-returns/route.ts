import { NextRequest,NextResponse } from "next/server";
import { withTenantScope, requirePermission } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { getPool, query } from "@/lib/db";
import { positiveQuantityText } from "@/lib/inventory-exact";
import { createSupplierReturn } from "@/lib/supplier-return-service";
import { resolveActiveLocation } from "@/lib/setup-state";
import { isUuid } from "@/lib/uuid";

export const GET = withTenantScope(async (request: NextRequest) => {
  const { session, error } = await requirePermission(PERMISSIONS.inventoryView);
  if (error) return error;
  const id = request.nextUrl.searchParams.get("id");
  if (!isUuid(id)) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const location = await resolveActiveLocation(session);
  if (!location) return NextResponse.json({ error: "no_location" }, { status: 409 });

  const { rows } = await query(
    `SELECT r.id, r.purchase_id, r.reason, r.total_value_rial::text AS total_value_rial
       FROM supplier_returns r
       JOIN purchases p ON p.id = r.purchase_id AND p.location_id = r.location_id
      WHERE r.id = $1 AND r.business_id = $2 AND r.location_id = $3`,
    [id, session.businessId, location.id],
  );
  if (!rows[0]) return NextResponse.json({ error: "not_found" }, { status: 404 });
  return NextResponse.json({ supplierReturn: rows[0] });
});

export const POST = withTenantScope(async (request:NextRequest) => {
 const {session,error}=await requirePermission(PERMISSIONS.purchasesManage);if(error)return error;
 const location=await resolveActiveLocation(session);if(!location)return NextResponse.json({error:"no_location"},{status:409});
 let body:{purchaseId?:string;settlementMethod?:"accounts_payable"|"cash"|"bank"|"supplier_receivable";
 reason?:string;idempotencyKey?:string;lines?:Array<{purchaseItemId?:string;inventoryLotId?:string|null;quantity?:string}>};
 try{body=await request.json();}catch{return NextResponse.json({error:"bad_request"},{status:400});}
 const client=await getPool().connect();try{await client.query("BEGIN");
 const result=await createSupplierReturn(client,{businessId:session.businessId,locationId:location.id,
  purchaseId:body.purchaseId??"",settlementMethod:body.settlementMethod??"accounts_payable",
  reason:body.reason??"",idempotencyKey:body.idempotencyKey??"",createdBy:session.sub,
  sync:{actorRole:session.role},lines:(body.lines??[]).map(l=>({purchaseItemId:l.purchaseItemId??"",inventoryLotId:l.inventoryLotId??null,
   quantity:positiveQuantityText(l.quantity??"")}))});
 await client.query("COMMIT");return NextResponse.json({ok:true,...result});
 }catch(err){await client.query("ROLLBACK");return NextResponse.json({error:(err as Error).message},{status:409});}
 finally{client.release();}
});
