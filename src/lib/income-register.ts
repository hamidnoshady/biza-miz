import { notCarryForwardSnapshotSql } from "./carry-forward-exclusion";
import { query } from "./db";
import { isValidIsoDate } from "./iso-date";
import { reportScopeLocationId } from "./report-scope";

const PAGE_SIZE = 30;
const MAX_PAGE = 10_000;

export type IncomeFilters = { from: string; to: string; page: number };
export type IncomeLine = {
  id: string;
  journalId: string;
  date: string;
  voucher: string | null;
  source: string | null;
  orderId: string | null;
  code: string;
  account: string;
  kind: "contra" | "gain" | "unclassified" | "income" | "closing";
  reversal: boolean;
  rial: string;
};

type IncomeRegister = {
  lines: IncomeLine[];
  recognized: string;
  closing: string;
  contra: string;
  more: boolean;
};

export function parseIncomeDates(
  input: Record<string, string | string[] | undefined>,
  defaults: { from: string; to: string },
): Pick<IncomeFilters, "from" | "to"> | null {
  const from = input.from ?? defaults.from;
  const to = input.to ?? defaults.to;
  if (!isValidIsoDate(from) || !isValidIsoDate(to) || from > to) return null;
  // At most one leap year's worth of dates, including both endpoints.
  if (Date.parse(to) - Date.parse(from) >= 366 * 86_400_000) return null;
  return { from, to };
}

export function parseIncomeFilters(
  input: Record<string, string | string[] | undefined>,
  defaults: { from: string; to: string },
): IncomeFilters | null {
  const dates = parseIncomeDates(input, defaults);
  const page = input.page ?? "1";
  if (!dates || typeof page !== "string" || !/^[1-9]\d{0,4}$/.test(page) || Number(page) > MAX_PAGE) return null;
  return { ...dates, page: Number(page) };
}

/**
 * The row detail of standard P&L's revenue slice. No source table can add an
 * income line; the order join resolves only a permitted, same-branch link.
 * Include year-end closings in the tie-out but disclose the movement separately.
 */
export async function readIncomeRegister(
  businessId: string,
  scope: { mode: "branch"; locationId: string },
  filters: IncomeFilters,
  canLinkOrders: boolean,
): Promise<IncomeRegister> {
  const locationId = reportScopeLocationId(scope);
  if (!locationId || !parseIncomeFilters({ ...filters, page: String(filters.page) }, filters)) {
    throw new Error("invalid_income_scope_or_filters");
  }
  const offset = (filters.page - 1) * PAGE_SIZE;
  const { rows } = await query<IncomeRegister>(
    `WITH income AS MATERIALIZED (
       SELECT jl.id, je.id AS journal_id, je.entry_date, je.posted_at,
              je.voucher_number, je.source_type, je.source_id, je.reverses_entry_id,
              a.code, a.name, jl.credit::numeric - jl.debit AS rial,
              CASE
                WHEN je.source_type = 'closing' OR je.posting_kind = 'closing' THEN 'closing'
                WHEN a.is_contra OR a.code IN ('4350', '4400') THEN 'contra'
                WHEN a.code IN ('4920', '4930', '4935') THEN 'gain'
                WHEN a.code IN ('4900', '4910') OR je.source_id IS NULL THEN 'unclassified'
                ELSE 'income'
              END AS kind
         FROM journal_entries je
         JOIN journal_lines jl ON jl.entry_id = je.id
         JOIN accounts a ON a.id = jl.account_id AND a.business_id = je.business_id AND a.type = 'revenue'
        WHERE je.business_id = $1 AND je.location_id = $2
          AND je.entry_date BETWEEN $3::date AND $4::date
          AND ${notCarryForwardSnapshotSql("je")}
     ), page AS (
       SELECT * FROM income
        ORDER BY entry_date DESC, posted_at DESC, id DESC
        LIMIT $5 OFFSET $6
     ), detail AS (
       SELECT COALESCE(jsonb_agg(jsonb_build_object(
         'id', p.id::text, 'journalId', p.journal_id, 'date', p.entry_date::text,
         'voucher', p.voucher_number, 'source', p.source_type, 'orderId', o.id,
         'code', p.code, 'account', p.name, 'kind', p.kind,
         'reversal', p.reverses_entry_id IS NOT NULL, 'rial', p.rial::text
       ) ORDER BY p.entry_date DESC, p.posted_at DESC, p.id DESC), '[]'::jsonb) AS lines
       FROM page p
       LEFT JOIN orders o ON $7 AND p.source_type = 'order' AND o.id = p.source_id
         AND o.location_id = $2
         AND EXISTS (SELECT 1 FROM locations l WHERE l.id = o.location_id AND l.business_id = $1)
     ), totals AS (
       SELECT COALESCE(SUM(rial), 0)::text AS recognized,
              COALESCE(SUM(rial) FILTER (WHERE kind = 'closing'), 0)::text AS closing,
              COALESCE(SUM(rial) FILTER (WHERE kind = 'contra'), 0)::text AS contra,
              COUNT(*) > $6::bigint + $5::bigint AS more
         FROM income
     )
     SELECT detail.lines, totals.* FROM detail CROSS JOIN totals`,
    [businessId, locationId, filters.from, filters.to, PAGE_SIZE, offset, canLinkOrders],
  );
  const row = rows[0];
  return { ...row, more: row.more && filters.page < MAX_PAGE };
}
