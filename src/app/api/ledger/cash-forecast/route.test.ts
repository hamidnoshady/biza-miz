import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from './route';

const mocks = vi.hoisted(() => ({ auth:vi.fn(), scope:vi.fn(), read:vi.fn(), query:vi.fn() }));
vi.mock('@/lib/auth',()=>({requirePermission:mocks.auth,withTenantScope:(fn:unknown)=>fn}));
vi.mock('@/lib/report-scope-service',()=>({authorizedReportBranchScope:mocks.scope,
  reportScopeDenialResponse:()=>new Response(null,{status:403})}));
vi.mock('@/lib/cash-forecast-service',()=>({readCashForecast:mocks.read}));
vi.mock('@/lib/db',()=>({query:mocks.query,withTenantTransaction:(_business:string,fn:()=>unknown)=>fn()}));

const url='http://localhost/api/ledger/cash-forecast';
const item={id:'ap:20',amount:'110',promise:null,due:'2026-12-26',direction:'out',label:'bill',href:'/accounting/entries'};
const edit=(fields:Record<string,unknown>={})=>new Request(url,{method:'POST',headers:{'user-agent':'test-agent'},body:JSON.stringify({
  id:item.id,amount:item.amount,previous:null,promise:'2026-12-28',asOf:'2026-12-26',branch:'b1',...fields,
})});

beforeEach(()=>{
  vi.resetAllMocks();
  mocks.auth.mockResolvedValue({session:{businessId:'tenant',locationId:'b1',sub:'actor'}});
  mocks.scope.mockResolvedValue({ok:true,scope:{locationId:'b1',location:{timezone:'Asia/Tehran'}}});
  mocks.read.mockResolvedValue({asOf:'2026-12-26',opening:'100',items:[item]});
});

describe('forecast route scope',()=>{
  it('does not read on ledger or branch denial',async()=>{
    mocks.auth.mockResolvedValueOnce({error:new Response(null,{status:403})});
    expect((await GET(new Request(url))).status).toBe(403);
    mocks.scope.mockResolvedValueOnce({ok:false,reason:'no_branch'});
    expect((await GET(new Request(url))).status).toBe(403);
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it('reads only the authorized tenant and branch',async()=>{
    const response=await GET(new Request(`${url}?days=7`));
    expect(mocks.auth.mock.calls).toEqual([['ledger.view']]);
    expect(mocks.read).toHaveBeenCalledWith('tenant','b1');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect((await response.json()).minimum).toBe('-10');
    expect((await GET(new Request(`${url}?branch=b2`))).status).toBe(400);
  });
  it('refuses edits after branch, day, amount or previous promise changes',async()=>{
    for(const change of [{branch:'b2'},{asOf:'2026-12-25'},{amount:'100'},{previous:'2026-12-27'}])
      expect((await POST(edit(change))).ok).toBe(false);
    expect(mocks.query).not.toHaveBeenCalled();
  });
  it.each(['ledger.view','ledger.post'])('rejects edits missing %s before touching forecast data',async permission=>{
    const denial=new Response(null,{status:403});
    const allowed={session:{businessId:'tenant',locationId:'b1',sub:'actor'}};
    mocks.auth.mockImplementation(async requested=>requested===permission ? {error:denial} : allowed);
    expect(await POST(edit())).toBe(denial);
    expect(mocks.scope).not.toHaveBeenCalled();
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
  });
  it('writes a planning event only when both permissions are granted',async()=>{
    expect((await POST(edit())).ok).toBe(true);
    expect(mocks.auth.mock.calls).toEqual([['ledger.view'],['ledger.post']]);
    expect(mocks.query.mock.calls[0][0]).toMatch(/INSERT INTO audit_log/);
    expect(mocks.query.mock.calls[0][1].slice(0,4)).toEqual(['tenant','b1','actor','ap:20']);
  });
});

describe('planning failures and audit',()=>{
  it.each(['40001','40P01'])('maps %s to a retryable conflict',async code=>{
    mocks.query.mockRejectedValueOnce({code});
    const response=await POST(edit());
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({error:'stale_plan'});
  });
  it('distinguishes an unconfigured branch',async()=>{
    mocks.read.mockRejectedValueOnce(Error('missing liquidity accounts'));
    const response=await GET(new Request(url));
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({error:'missing_liquidity_accounts'});
  });
  it.each(['2026-12-25','2031-12-27'])('rejects %s without writing',async promise=>{
    const response=await POST(edit({promise}));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({error:'invalid_plan'});
    expect(mocks.query).not.toHaveBeenCalled();
  });
  it('honors the switched location and inclusive five-year limit',async()=>{
    mocks.auth.mockResolvedValue({session:{businessId:'tenant',locationId:'home',activeLocationId:'b1',sub:'actor'}});
    expect((await GET(new Request(url))).status).toBe(200);
    const response=await POST(edit({promise:'2031-12-26'}));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(mocks.query.mock.calls[0][1][6]).toBe('test-agent');
    mocks.auth.mockResolvedValue({session:{locationId:'b1',activeLocationId:'b2'}});
    expect(await (await GET(new Request(url))).json()).toEqual({error:'branch_changed'});
  });
});
