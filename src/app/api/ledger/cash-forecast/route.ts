import { NextResponse } from 'next/server';
import { requirePermission, withTenantScope } from '@/lib/auth';
import { PERMISSIONS } from '@/lib/permissions';
import { authorizedReportBranchScope, reportScopeDenialResponse } from '@/lib/report-scope-service';
import { withTenantTransaction, query } from '@/lib/db';
import { isValidIsoDate } from '@/lib/iso-date';
import { forecast } from '@/lib/cash-forecast';
import { readCashForecast } from '@/lib/cash-forecast-service';

import { clientIpFrom } from '@/lib/rate-limit';

const headers = { 'Cache-Control': 'private, no-store' };
const clean = (value:string) => value.replace(/[\p{Cc}]/gu, '').slice(0,512);
const reject = (error:string,status:number) => NextResponse.json({error},{status,headers});
async function handle(request:Request, edit:boolean) {
  const { session, error } = await requirePermission(PERMISSIONS.ledgerView);
  if (error) return error;
  if (edit) {
    const { error: editError } = await requirePermission(PERMISSIONS.ledgerPost);
    if (editError) return editError;
  }
  const resolved = await authorizedReportBranchScope(session);
  if(!resolved.ok) return reportScopeDenialResponse(resolved.reason);
  const {locationId,location} = resolved.scope;
  const requestedBranch = session.activeLocationId ?? session.locationId;
  if(requestedBranch && requestedBranch !== locationId) return reject('branch_changed',409);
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
  try {
    return await withTenantTransaction(session.businessId,async()=>{
      const {asOf,opening,items}=await readCashForecast(session.businessId,locationId);
      if(edit){
        const item=items.find(i=>i.id===body.id);
        if(!item || body.asOf!==asOf || item.amount!==body.amount || item.promise!==body.previous) return reject('stale_plan',409);
        if (body.promise) {
          const limit = new Date(asOf);
          limit.setUTCFullYear(limit.getUTCFullYear()+5);
          if (limit.getUTCDate() !== Number(asOf.slice(-2))) limit.setUTCDate(0);
          if (body.promise < asOf || body.promise > limit.toISOString().slice(0,10)) return reject('invalid_plan',400);
        }
        if(item.promise!==body.promise) await query(`INSERT INTO audit_log(business_id,location_id,user_id,action,entity,entity_id,payload,ip_address,user_agent)
          VALUES($1,$2,$3,'cash_forecast.schedule','cash_forecast',$4,$5::jsonb,$6,$7)`,
          [session.businessId,locationId,session.sub,item.id,JSON.stringify({asOf,amount:item.amount,previous:item.promise,promise:body.promise}),
            clean(clientIpFrom(request.headers,Number(process.env.TRUSTED_PROXY_HOPS ?? '1'))),clean(request.headers.get('user-agent') ?? '') || null]);
        return NextResponse.json({ok:true},{headers});
      }
      return NextResponse.json({asOf,branch:locationId,zone:location.timezone,opening,...forecast(opening,asOf,Number(days) as 7|30|90,scenario,items)},
        {headers});
    },{locationId,userId:session.sub,isolationLevel:edit?'serializable':'repeatable read'});
  } catch (cause) {
    if (cause && typeof cause === 'object' && 'code' in cause && (cause.code === '40001' || cause.code === '40P01')) return reject('stale_plan',409);
    if (cause instanceof Error && cause.message === 'missing liquidity accounts') return reject('missing_liquidity_accounts',422);
    throw cause;
  }
}
export const GET=withTenantScope(async(request:Request)=>handle(request,false));
export const POST=withTenantScope(async(request:Request)=>handle(request,true));
