import { NextResponse } from 'next/server';
import { requirePermissions, withTenantScope } from '@/lib/auth';
import { PERMISSIONS } from '@/lib/permissions';
import { authorizedReportBranchScope, reportScopeDenialResponse } from '@/lib/report-scope-service';
import { withTenantTransaction, query } from '@/lib/db';
import { isValidIsoDate } from '@/lib/iso-date';
import { forecast } from '@/lib/cash-forecast';
import { readCashForecast } from '@/lib/cash-forecast-service';

const reject = (error:string,status:number) => NextResponse.json({error},{status});
async function handle(request:Request, edit:boolean) {
  const {session,error} = await requirePermissions(PERMISSIONS.ledgerView, ...(edit ? [PERMISSIONS.ledgerPost] : []));
  if(error) return error;
  const resolved = await authorizedReportBranchScope(session);
  if(!resolved.ok) return reportScopeDenialResponse(resolved.reason);
  const {locationId,location} = resolved.scope;
  if(session.locationId && session.locationId !== locationId) return reject('branch_changed',409);
  const params = new URL(request.url).searchParams;
  const days = params.get('days') ?? '30';
  const scenario = params.get('scenario') ?? 'base';
  if((days !== '7' && days !== '30' && days !== '90') ||
    (scenario !== 'base' && scenario !== 'conservative' && scenario !== 'optimistic') ||
    Array.from(params.keys()).some(k=>!['days','scenario'].includes(k) || params.getAll(k).length!==1)) return reject('invalid_filter',400);
  const body = edit ? await request.json().catch(()=>null) : null;
  if(edit && (!body || typeof body.id !== 'string' || typeof body.amount !== 'string' || body.branch !== locationId ||
    (body.previous !== null && !isValidIsoDate(body.previous)) || !isValidIsoDate(body.asOf) ||
    (body.promise !== null && !isValidIsoDate(body.promise)))) return reject('invalid_plan',400);
  return withTenantTransaction(session.businessId,async()=>{
    const {asOf,opening,items}=await readCashForecast(session.businessId,locationId);
    if(edit){
      const item=items.find(i=>i.id===body.id);
      if(!item || body.asOf!==asOf || item.amount!==body.amount || item.promise!==body.previous || (body.promise && body.promise<asOf)) return reject('stale_plan',409);
      if(item.promise!==body.promise) await query(`INSERT INTO audit_log(business_id,location_id,user_id,action,entity,entity_id,payload)
        VALUES($1,$2,$3,'cash_forecast.schedule','cash_forecast',$4,$5::jsonb)`,
        [session.businessId,locationId,session.sub,item.id,JSON.stringify({asOf,amount:item.amount,previous:item.promise,promise:body.promise})]);
      return NextResponse.json({ok:true});
    }
    return NextResponse.json({asOf,branch:locationId,zone:location.timezone,opening,...forecast(opening,asOf,Number(days) as 7|30|90,scenario,items)},
      {headers:{'Cache-Control':'private, no-store'}});
  },{locationId,userId:session.sub,isolationLevel:edit?'serializable':'repeatable read'});
}
export const GET=withTenantScope(async(request:Request)=>handle(request,false));
export const POST=withTenantScope(async(request:Request)=>handle(request,true));
