import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import { readCashForecast } from './cash-forecast-service';
import { forecast } from './cash-forecast';

const query = vi.hoisted(()=>vi.fn());
vi.mock('./db',()=>({query}));
vi.mock('./business-day-service',()=>({locationBusinessToday:()=> '2026-12-26'}));

it('allocates partial settlements and reversals FIFO, isolating unattributed lines and cheque settlements',async()=>{
  // Run the actual window expressions on a small in-memory lines relation.
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE lines(id INTEGER, entry_date TEXT, posted_at INTEGER, party TEXT, charge INTEGER, payment INTEGER);
      INSERT INTO lines VALUES (1,'2026-12-01',1,'a',100,0),(2,'2026-12-01',2,'a',80,0),
        (3,'2026-12-02',3,'a',0,130),(4,'2026-12-03',4,'a',20,0),
        (5,'2026-12-04',5,NULL,50,0),(6,'2026-12-05',6,NULL,0,10),
        (7,'2026-12-06',7,'b',60,0),(8,'2026-12-07',8,'b',0,60);`);
    query.mockImplementation((sql:string,args:unknown[])=>{
      expect(args.slice(0,2)).toEqual(['tenant','branch']);
      if(sql.includes('FROM accounts a LEFT JOIN')) {
        expect(sql).toContain('NOT is_carry_forward_snapshot(je)');
        return {rows:[{id:'cash',code:'1100',type:'asset',balance:'100'}, {id:'clear',code:'1120',type:'asset',balance:'999'}]};
      }
      if(sql.includes('WITH lines')) {
        expect(sql).toContain('NOT is_carry_forward_snapshot(je)');
        expect(sql).toContain('je.location_id=$2');
        if(sql.includes("'ap:'")) {
          expect(sql).toContain('jl.credit AS charge, jl.debit AS payment');
          return {rows:[]};
        }
        expect(sql).toContain('jl.debit AS charge, jl.credit AS payment');
        const window = sql.split('allocated AS (')[1].split(') SELECT')[0];
        const remaining = sql.split('least(')[1].split(')::text')[0];
        const filter = sql.slice(sql.indexOf('WHERE f.charge'));
        return {rows:db.prepare(`WITH allocated AS (${window}) SELECT 'ar:' || id AS id, 'entry' AS entry,
          entry_date AS posted, NULL AS name, '2026-12-26' AS due, CAST(min(${remaining}) AS TEXT) AS amount
          FROM allocated f ${filter}`).all()};
      }
      if(sql.includes('FROM cheques ch')) {
        expect(args[2]).toEqual(['on_hand','in_collection','issued']);
        expect(sql).toContain('origin.entry_date::text AS posted');
        expect(sql).toContain('SELECT je.id,je.entry_date');
        return {rows:[{id:'b',incoming:true,amount:'60',due:'2026-12-26',entry:'received',posted:'2026-12-15'}]};
      }
      expect(sql).toContain("entity='cash_forecast'");
      expect(sql).toMatch(/DISTINCT ON \(entity_id\).*ORDER BY entity_id,id DESC/s);
      expect(args[2]).toEqual(['ar:2','ar:4','ar:5','cheque:b']);
      return {rows:[{entity_id:'ar:2',amount:'50',promise:'2026-12-27'},{entity_id:'ar:4',amount:'21',promise:'2026-12-28'}]};
    });
    const {opening,asOf,items}=await readCashForecast('tenant','branch');
    expect(opening).toBe('100');
    expect(items.map(i=>[i.amount,i.promise])).toEqual([['50','2026-12-27'],['20',null],['40',null],['60',null]]);
    expect(items[3].href).toContain('dateFrom=2026-12-15&dateTo=2026-12-15');
    expect(forecast(opening,asOf,7,'base',items).daily[0].inflow).toBe('120');
  } finally { db.close(); }
});
