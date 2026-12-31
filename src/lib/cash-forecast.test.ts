import { describe, expect, it } from 'vitest';
import { forecast, type Commitment } from './cash-forecast';

const today = '2028-02-28';
const receipt: Commitment = { id:'ar:1', direction:'in', amount:'101', due:'2028-02-27', promise:null, label:'', href:'' };
const bill: Commitment = { ...receipt, id:'ap:2', direction:'out', amount:'102' };

describe('branch cash projection',()=>{
  it('keeps overdue exposure visible without relying on collection',()=>{
    const result=forecast('100',today,7,'base',[receipt,bill]);
    expect(result.firstShortfall).toBe(today);
    expect(result.minimum).toBe('-2');
    expect(result.items[0]).toMatchObject({overdue:true,included:false});
    expect(forecast('100',today,7,'optimistic',[receipt,bill]).daily[0].balance).toBe('99');
  });
  it('keeps promises separate from original dates and uses calendar days',()=>{
    const result=forecast('0',today,7,'conservative',[{...receipt,promise:'2028-02-29'},
      {...bill,due:'2028-03-05'}, {...receipt,id:'other',due:null}]);
    expect(result.daily).toHaveLength(7);
    expect(result.daily[1].inflow).toBe('101');
    expect(result.daily[6]).toMatchObject({date:'2028-03-05',balance:'-1'});
    expect(forecast('0',today,7,'base',[{...bill,due:'2028-03-06'}]).items[0].included).toBe(false);
    expect(result.items.map(i=>i.included)).toEqual([true,true,false]);
    expect(result.items[0].due).toBe(receipt.due);
  });
  it('never rounds large rial, even if the opening is negative',()=>{
    const result=forecast('-1',today,90,'base',[{...receipt,amount:'9007199254740993123',due:today}]);
    expect(result.daily[89].balance).toBe('9007199254740993122');
    expect(result.firstShortfall).toBe(today);
  });
  it('refuses duplicates, invalid dates and fractional amounts',()=>{
    for(const rows of [[bill,bill],[{...receipt,amount:'0.3'}],[{...bill,due:'2028-02-30'}]])
      expect(()=>forecast('0',today,30,'base',rows)).toThrow();
  });
});
