import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from './route';

const mocks = vi.hoisted(() => ({ auth:vi.fn(), scope:vi.fn(), read:vi.fn(), query:vi.fn() }));
vi.mock('@/lib/auth',()=>({requirePermissions:mocks.auth,withTenantScope:(fn:unknown)=>fn}));
vi.mock('@/lib/report-scope-service',()=>({authorizedReportBranchScope:mocks.scope,
  reportScopeDenialResponse:()=>new Response(null,{status:403})}));
vi.mock('@/lib/cash-forecast-service',()=>({readCashForecast:mocks.read}));
vi.mock('@/lib/db',()=>({query:mocks.query,withTenantTransaction:(_business:string,fn:()=>unknown)=>fn()}));

const url='http://localhost/api/ledger/cash-forecast';
const item={id:'ap:20',amount:'110',promise:null,due:'2026-12-26',direction:'out',label:'bill',href:'/accounting/entries'};
const edit=(fields:Record<string,unknown>={})=>new Request(url,{method:'POST',body:JSON.stringify({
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
  it('writes a planning event only when edit permission is granted',async()=>{
    expect((await POST(edit())).ok).toBe(true);
    expect(mocks.auth).toHaveBeenCalledWith('ledger.view','ledger.post');
    expect(mocks.query.mock.calls[0][0]).toMatch(/INSERT INTO audit_log/);
    expect(mocks.query.mock.calls[0][1].slice(0,4)).toEqual(['tenant','b1','actor','ap:20']);
  });
});
