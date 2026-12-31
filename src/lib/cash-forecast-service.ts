import { query } from './db';
import { classifyAccounts, isUsableLiquidity, type ClassifiableAccount } from './account-classification';
import { notCarryForwardSnapshotSql } from './carry-forward-exclusion';
import { AR_CUSTOMER_ATTRIBUTION_SQL, AR_CUSTOMER_ID_SQL } from './ar-attribution';
import { AP_SUPPLIER_ATTRIBUTION_SQL, AP_SUPPLIER_ID_SQL } from './ap-attribution';
import { WELL_KNOWN_CODES } from './coa-template';
import { CHEQUE_OUTSTANDING_STATUSES } from './cheques';
import { locationBusinessToday } from './business-day-service';
import type { Commitment } from './cash-forecast';

// Same control accounts and FIFO ordering as the aging reports. Apply the branch
// predicate BEFORE payment allocation; a different branch cannot settle this one.
function outstanding(incoming: boolean) {
  const party = incoming ? AR_CUSTOMER_ID_SQL : AP_SUPPLIER_ID_SQL;
  const [charge, payment] = incoming ? ['debit','credit'] : ['credit','debit'];
  return `WITH lines AS (
    SELECT jl.id, je.id AS entry, je.source_type, je.source_id, je.entry_date, je.posted_at,
      ${party} AS party, jl.${charge} AS charge, jl.${payment} AS payment
    ${incoming ? AR_CUSTOMER_ATTRIBUTION_SQL : AP_SUPPLIER_ATTRIBUTION_SQL}
    WHERE je.business_id=$1 AND je.location_id=$2 AND je.entry_date <= $3::date
      AND jl.account_id=(SELECT id FROM accounts WHERE business_id=$1 AND code=$4)
  ), allocated AS (
    SELECT *, sum(charge) OVER (PARTITION BY party ORDER BY entry_date, posted_at, id ROWS UNBOUNDED PRECEDING)
        - sum(payment) OVER (PARTITION BY party) AS remaining FROM lines
  ) SELECT '${incoming ? 'ar' : 'ap'}:' || f.id AS id, f.entry, f.entry_date::text AS posted,
    least(f.charge, f.remaining)::text AS amount, ${incoming ? 'c.name' : 'coalesce(pa.name,s.name)'} AS name,
    ${incoming ? 'NULL::text' : `coalesce(p.payment_due_date, ip.payment_due_date, e.due_date)::text`} AS due
    FROM allocated f ${incoming ? `LEFT JOIN parties c ON c.id=f.party AND c.business_id=$1` : `
    LEFT JOIN suppliers s ON s.id=f.party AND s.location_id=$2
    LEFT JOIN parties pa ON pa.id=s.party_id AND pa.business_id=$1
    LEFT JOIN purchases p ON f.source_type='purchase' AND p.id=f.source_id AND p.location_id=$2
    LEFT JOIN item_purchases ip ON f.source_type='item_purchase' AND ip.id=f.source_id AND ip.business_id=$1 AND ip.location_id=$2
    LEFT JOIN expenses e ON f.source_type='expense' AND e.id=f.source_id AND e.business_id=$1 AND e.location_id=$2`}
    WHERE f.charge>0 AND f.remaining>0 ORDER BY f.entry_date, f.id`;
}

export async function readCashForecast(business: string, branch: string) {
  const asOf = await locationBusinessToday(business, branch);
  const args = [business, branch, asOf];
  const accounts = await query<ClassifiableAccount & Record<string, unknown> & { balance: string }>(`
    SELECT a.id,a.code,a.type,a.parent_id AS "parentId",coalesce(b.balance,0)::text AS balance
    FROM accounts a LEFT JOIN (
      SELECT jl.account_id, sum(jl.debit-jl.credit) AS balance FROM journal_lines jl
      JOIN journal_entries je ON je.id=jl.entry_id WHERE je.business_id=$1 AND je.location_id=$2
      AND je.entry_date <= $3::date AND ${notCarryForwardSnapshotSql('je')} GROUP BY jl.account_id
    ) b ON b.account_id=a.id WHERE a.business_id=$1`, args);
  const roles = classifyAccounts(accounts.rows);
  const liquid = accounts.rows.filter(a => isUsableLiquidity(roles.get(a.id)));
  if (!liquid.length) throw Error('missing liquidity accounts');
  const opening = String(liquid.reduce((total, a) => total + BigInt(a.balance), BigInt(0)));
  const items: Commitment[] = [];
  for (const incoming of [true,false]) {
    const code = incoming ? WELL_KNOWN_CODES.accountsReceivable : WELL_KNOWN_CODES.accountsPayable;
    const result = await query<{id:string; entry:string; posted:string; amount:string; name:string|null; due:string|null}>(outstanding(incoming), [...args,code]);
    for (const row of result.rows) items.push({
      id:row.id, direction:incoming?'in':'out', amount:row.amount, due:row.due, promise:null,
      label:(incoming?'دریافتنی':'پرداختنی') + ' · ' + (row.name ?? 'طرف نامشخص') + ' · ' + row.entry.slice(0,8),
      href:`/accounting/entries?entry=${row.entry}&dateFrom=${row.posted}&dateTo=${row.posted}`,
    });
  }
  const cheques = await query<{id:string;incoming:boolean;amount:string;due:string;serial_number:string;entry:string|null;posted:string}>(`
    SELECT ch.id,ch.direction='receivable' AS incoming,ch.amount::text,ch.due_date::text AS due,
      ch.serial_number,origin.id AS entry,origin.entry_date::text AS posted
    FROM cheques ch LEFT JOIN LATERAL (
      SELECT je.id,je.entry_date FROM journal_entries je WHERE je.business_id=$1 AND je.location_id=$2
        AND je.source_type='cheque' AND je.source_id=ch.id AND je.posting_kind IN ('cheque_received','cheque_issued')
      ORDER BY je.posted_at,je.id LIMIT 1
    ) origin ON true
    WHERE ch.business_id=$1 AND ch.location_id=$2 AND ch.status=ANY($3) AND ch.issue_date <= $4::date
    ORDER BY ch.due_date,ch.id`,
    [business,branch,CHEQUE_OUTSTANDING_STATUSES,asOf]);
  for (const c of cheques.rows) items.push({id:`cheque:${c.id}`,direction:c.incoming?'in':'out',amount:c.amount,
    due:c.due,promise:null,label:`چک ${c.serial_number}`,href:c.entry ? `/accounting/entries?entry=${c.entry}&dateFrom=${c.posted}&dateTo=${c.posted}` : "/accounting/cheques"});
  // Append-only planning events, separate from journal and document state.
  const plans = await query<{entity_id:string;promise:string|null;amount:string}>(`
    SELECT DISTINCT ON (entity_id) entity_id,payload->>'promise' AS promise,payload->>'amount' AS amount
    FROM audit_log WHERE business_id=$1 AND location_id=$2 AND action='cash_forecast.schedule' AND entity='cash_forecast'
    AND entity_id=ANY($3::text[]) ORDER BY entity_id,id DESC`, [business,branch,items.map(i=>i.id)]);
  const latest = new Map(plans.rows.map(p=>[p.entity_id,p]));
  for (const item of items) {
    const plan = latest.get(item.id);
    if (plan?.amount === item.amount) item.promise=plan.promise;
  }
  return {asOf,opening,items};
}
