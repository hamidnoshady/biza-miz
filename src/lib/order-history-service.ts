import { query } from "./db";
import { shiftInBranchSql } from "./shift-branch-scope";
import { normalizePosSearchText } from "./pos-selection";
import type { OrderHistoryFilters } from "./order-history";

export interface OrderHistoryRow {
  id: string;
  order_number: string;
  type: "dine_in" | "takeaway" | "delivery";
  status: "open" | "held" | "completed" | "voided";
  table_id: string | null;
  table_name: string | null;
  customer_id: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  total: string;
  opened_at: string;
  closed_at: string | null;
  /** The live line names, for the table's primary cell and its search text. */
  items_summary: string;
  /** Positive tenders recorded against the order, for the payment column. */
  payment_methods: string[];
  /** A customer return has been posted against this order. */
  refunded: boolean;
}

export interface OrderHistorySummary {
  /** Sum of completed order totals in the filtered window. */
  revenue: string;
  /** Completed orders in the filtered window. */
  settledCount: number;
  /** Refunds posted plus voided order totals, in Rial. */
  refundsAndVoids: string;
  /** Rounded revenue / settledCount. */
  averageOrder: string;
}

export interface OrderHistoryResult {
  orders: OrderHistoryRow[];
  page: number;
  pageSize: number;
  pageCount: number;
  /** Orders matching every active filter (status, search, type, payment, shift, range). */
  totalCount: number;
  /** Orders in the date range/shift independent of the status/search filters. */
  periodTotalCount: number;
  statusCounts: Record<"all" | "open" | "held" | "completed" | "voided" | "refunded", number>;
  summary: OrderHistorySummary;
  tables: { id: string; name: string }[];
  shifts: { id: string; employeeName: string; startedAt: string; endedAt: string | null }[];
}

interface DbOrderHistoryRow extends Record<string, unknown> {
  id: string;
  order_number: string;
  type: OrderHistoryRow["type"];
  status: OrderHistoryRow["status"];
  table_id: string | null;
  table_name: string | null;
  customer_id: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  total: string;
  opened_at: Date | string;
  closed_at: Date | string | null;
  items_summary: string | null;
  payment_methods: string[] | null;
  refunded: boolean;
}

function iso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function escapedLike(value: string): string {
  return `%${normalizePosSearchText(value).replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
}

/**
 * The filtered order set, shared by the page rows and every aggregate so the
 * KPI strip can never count a different window than the table below it.
 *
 * Parameter positions:
 *   $1 location, $2 business, $3 timezone, $4 from, $5 to, $6 status,
 *   $7 type, $8 table, $9 shift, $10 payment method, $11 search.
 */
function historyWhere(filters: OrderHistoryFilters, includeStatus: boolean): { sql: string; params: unknown[] } {
  const search = filters.search ? escapedLike(filters.search) : null;
  const params: unknown[] = [
    "", // $1 location id is filled by the caller.
    "", // $2 business id is filled by the caller.
    "Asia/Tehran", // $3 branch timezone is filled by the caller.
    filters.from,
    filters.to,
    includeStatus ? filters.status : null,
    filters.type,
    filters.tableId,
    filters.shiftId,
    filters.paymentMethod,
    search,
  ];
  return {
    sql: `o.location_id=$1
      AND o.status IN ('completed', 'voided')
      AND ($4::date IS NULL OR (o.opened_at AT TIME ZONE $3)::date >= $4::date)
      AND ($5::date IS NULL OR (o.opened_at AT TIME ZONE $3)::date <= $5::date)
      AND ($6::text IS NULL OR (
        CASE WHEN $6::text = 'refunded'
          THEN EXISTS (SELECT 1 FROM customer_returns cr WHERE cr.order_id = o.id)
          ELSE o.status::text = $6::text
        END
      ))
      AND ($7::text IS NULL OR o.type::text=$7)
      AND ($8::uuid IS NULL OR o.table_id=$8::uuid)
      AND ($9::uuid IS NULL OR EXISTS (
        SELECT 1 FROM employee_shifts s
         WHERE s.id=$9::uuid AND s.business_id=$2
           AND ${shiftInBranchSql("s", "$1")}
           AND o.opened_at >= s.started_at
           AND (s.ended_at IS NULL OR o.opened_at <= s.ended_at)
      ))
      AND ($10::text IS NULL OR EXISTS (
        SELECT 1 FROM payments p WHERE p.order_id=o.id AND p.method::text=$10
      ))
      AND ($11::text IS NULL OR (
        o.order_number::text ILIKE $11 ESCAPE E'\\\\'
        OR COALESCE(c.name,'') ILIKE $11 ESCAPE E'\\\\'
        OR COALESCE(c.phone,'') ILIKE $11 ESCAPE E'\\\\'
        OR COALESCE(dt.name,'') ILIKE $11 ESCAPE E'\\\\'
      ))`,
    params,
  };
}

function orderBy(filters: OrderHistoryFilters): string {
  const direction = filters.direction === "asc" ? "ASC" : "DESC";
  switch (filters.sort) {
    case "number":
      return `o.order_number ${direction}, o.opened_at DESC`;
    case "total":
      return `o.total ${direction}, o.opened_at DESC`;
    case "status":
      return `CASE o.status WHEN 'open' THEN 1 WHEN 'held' THEN 2 WHEN 'completed' THEN 3 WHEN 'voided' THEN 4 ELSE 5 END ${direction}, o.opened_at DESC`;
    case "date":
    default:
      return `o.opened_at ${direction}, o.id ${direction}`;
  }
}

/** Complete, branch-scoped, indexed/searchable order history with stable pagination. */
export async function listOrderHistory(input: {
  businessId: string;
  locationId: string;
  timeZone: string;
  filters: OrderHistoryFilters;
  canReviewShifts: boolean;
}): Promise<OrderHistoryResult> {
  const { filters } = input;
  const pageOffset = (filters.page - 1) * filters.pageSize;

  const buildParams = (includeStatus: boolean) => {
    const built = historyWhere(filters, includeStatus);
    built.params[0] = input.locationId;
    built.params[1] = input.businessId;
    built.params[2] = input.timeZone;
    return built;
  };
  const filteredWhere = buildParams(true);
  const filteredCountParams = [...filteredWhere.params];
  const filtered = {
    sql: filteredWhere.sql,
    params: [...filteredWhere.params, filters.pageSize, pageOffset],
  };
  const allStatuses = buildParams(false);

  const [ordersResult, countResult, filteredCountResult, summaryResult, refundResult, tableResult, shiftResult] = await Promise.all([
    query<DbOrderHistoryRow>(
      `SELECT o.id, o.order_number::text, o.type::text, o.status::text,
              o.table_id, dt.name AS table_name, o.customer_id,
              c.name AS customer_name, c.phone AS customer_phone,
              o.total::text, o.opened_at, o.closed_at,
              COALESCE((
                SELECT string_agg(oi.name_snapshot, '، ' ORDER BY oi.created_at, oi.id)
                  FROM order_items oi
                 WHERE oi.order_id = o.id AND oi.status <> 'voided'
              ), '') AS items_summary,
              COALESCE((
                SELECT json_agg(DISTINCT p.method::text)
                  FROM payments p
                 WHERE p.order_id = o.id AND p.amount > 0
              ), '[]'::json) AS payment_methods,
              EXISTS (SELECT 1 FROM customer_returns cr WHERE cr.order_id = o.id) AS refunded
         FROM orders o
         LEFT JOIN dining_tables dt ON dt.id=o.table_id
         LEFT JOIN parties c ON c.id=o.customer_id
        WHERE ${filtered.sql}
        ORDER BY ${orderBy(filters)}
        LIMIT $12 OFFSET $13`,
      filtered.params,
    ),
    query<{
      total_count: string;
      open_count: string;
      held_count: string;
      completed_count: string;
      voided_count: string;
      refunded_count: string;
    }>(
      `SELECT count(*)::text AS total_count,
              count(*) FILTER (WHERE o.status='open')::text AS open_count,
              count(*) FILTER (WHERE o.status='held')::text AS held_count,
              count(*) FILTER (WHERE o.status='completed')::text AS completed_count,
              count(*) FILTER (WHERE o.status='voided')::text AS voided_count,
              count(*) FILTER (WHERE EXISTS (
                SELECT 1 FROM customer_returns cr WHERE cr.order_id = o.id
              ))::text AS refunded_count
         FROM orders o
         LEFT JOIN dining_tables dt ON dt.id=o.table_id
         LEFT JOIN parties c ON c.id=o.customer_id
        WHERE ${allStatuses.sql}`,
      allStatuses.params,
    ),
    query<{ total_count: string }>(
      `SELECT count(*)::text AS total_count
         FROM orders o
         LEFT JOIN dining_tables dt ON dt.id=o.table_id
         LEFT JOIN parties c ON c.id=o.customer_id
        WHERE ${filteredWhere.sql}`,
      filteredCountParams,
    ),
    query<{ revenue: string; settled_count: string; voided_total: string }>(
      `SELECT COALESCE(sum(o.total) FILTER (WHERE o.status='completed'), 0)::text AS revenue,
              count(*) FILTER (WHERE o.status='completed')::text AS settled_count,
              COALESCE(sum(o.total) FILTER (WHERE o.status='voided'), 0)::text AS voided_total
         FROM orders o
         LEFT JOIN dining_tables dt ON dt.id=o.table_id
         LEFT JOIN parties c ON c.id=o.customer_id
        WHERE ${allStatuses.sql}`,
      allStatuses.params,
    ),
    query<{ refund_total: string }>(
      `SELECT COALESCE(sum(cr.refund_amount_rial), 0)::text AS refund_total
         FROM customer_returns cr
         JOIN orders o ON o.id = cr.order_id
         LEFT JOIN dining_tables dt ON dt.id=o.table_id
         LEFT JOIN parties c ON c.id=o.customer_id
        WHERE ${allStatuses.sql}`,
      allStatuses.params,
    ),
    query<{ id: string; name: string }>(
      `SELECT id, name FROM dining_tables
        WHERE location_id=$1
        ORDER BY name, id`,
      [input.locationId],
    ),
    input.canReviewShifts
      ? query<{ id: string; employee_name: string; started_at: Date | string; ended_at: Date | string | null }>(
          `SELECT s.id, u.full_name AS employee_name, s.started_at, s.ended_at
             FROM employee_shifts s
             JOIN users u ON u.id=s.employee_id AND u.business_id=s.business_id
            WHERE s.business_id=$1 AND ${shiftInBranchSql("s", "$2")}
              AND (
                (
                  ($3::date IS NULL OR COALESCE(s.ended_at, now()) >= ($3::date::timestamp AT TIME ZONE $5))
                  AND ($4::date IS NULL OR s.started_at < (($4::date + 1)::timestamp AT TIME ZONE $5))
                )
                OR s.id=$6::uuid
              )
            ORDER BY (s.id=$6::uuid) DESC, s.started_at DESC, s.id DESC
            LIMIT 250`,
          [input.businessId, input.locationId, filters.from, filters.to, input.timeZone, filters.shiftId],
        )
      : Promise.resolve({ rows: [] as { id: string; employee_name: string; started_at: Date | string; ended_at: Date | string | null }[] }),
  ]);

  const count = countResult.rows[0];
  const periodTotalCount = Number(count?.total_count ?? 0);
  const totalCount = Number(filteredCountResult.rows[0]?.total_count ?? 0);
  const revenue = BigInt(summaryResult.rows[0]?.revenue ?? "0");
  const settledCount = Number(summaryResult.rows[0]?.settled_count ?? 0);
  const voidedTotal = BigInt(summaryResult.rows[0]?.voided_total ?? "0");
  const refundTotal = BigInt(refundResult.rows[0]?.refund_total ?? "0");
  return {
    orders: ordersResult.rows.map((row) => ({
      id: row.id,
      order_number: row.order_number,
      type: row.type,
      status: row.status,
      table_id: row.table_id,
      table_name: row.table_name,
      customer_id: row.customer_id,
      customer_name: row.customer_name,
      customer_phone: row.customer_phone,
      total: row.total,
      opened_at: iso(row.opened_at)!,
      closed_at: iso(row.closed_at),
      items_summary: row.items_summary ?? "",
      payment_methods: Array.isArray(row.payment_methods) ? row.payment_methods : [],
      refunded: Boolean(row.refunded),
    })),
    page: filters.page,
    pageSize: filters.pageSize,
    pageCount: Math.max(1, Math.ceil(totalCount / filters.pageSize)),
    totalCount,
    periodTotalCount,
    statusCounts: {
      all: periodTotalCount,
      open: Number(count?.open_count ?? 0),
      held: Number(count?.held_count ?? 0),
      completed: Number(count?.completed_count ?? 0),
      voided: Number(count?.voided_count ?? 0),
      refunded: Number(count?.refunded_count ?? 0),
    },
    summary: {
      revenue: revenue.toString(),
      settledCount,
      refundsAndVoids: (voidedTotal + refundTotal).toString(),
      averageOrder: settledCount > 0 ? (revenue / BigInt(settledCount)).toString() : "0",
    },
    tables: tableResult.rows,
    shifts: shiftResult.rows.map((shift) => ({
      id: shift.id,
      employeeName: shift.employee_name,
      startedAt: iso(shift.started_at)!,
      endedAt: iso(shift.ended_at),
    })),
  };
}
