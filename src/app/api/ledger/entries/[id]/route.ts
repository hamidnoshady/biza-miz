import { NextRequest, NextResponse } from "next/server";
import { withTenantScope, requirePermission } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { query } from "@/lib/db";
import { accessibleLocationsFor } from "@/lib/setup-state";
import { readPostedVoucher } from "@/lib/journal-service";
import { isUuid } from "@/lib/uuid";

interface Ctx {
  params: Promise<{ id: string }>;
}

interface EntryRow extends Record<string, unknown> {
  id: string;
  entry_date: string;
  memo: string | null;
  source_type: string | null;
  source_id: string | null;
  location_name: string | null;
  created_by_name: string | null;
  posted_at: string;
  reverses_entry_id: string | null;
  reversed_at: string | null;
}

interface LineRow extends Record<string, unknown> {
  id: string;
  account_id: string;
  account_code: string;
  account_name: string;
  financial_account_id: string | null;
  financial_account_name: string | null;
  bank_name: string | null;
  terminal_number: string | null;
  debit: string;
  credit: string;
}

/**
 * One posted journal entry with its lines — the drill-down a source history
 * needs (issue #833): the fixed-asset register's history opens the exact
 * entry a depreciation/reversal/disposal caused, by its stored id, never by
 * guessing at memo text. The list view (`/api/ledger/entries`) stays the
 * book; this is «show me this document». A/R and A/P statements use the same
 * tenant-scoped, ledger.view-protected document for their drill-down (#825).
 */
export const GET = withTenantScope(async (_request: NextRequest, ctx: Ctx) => {
  const { session, error } = await requirePermission(PERMISSIONS.ledgerView);
  if (error) return error;

  const { id } = await ctx.params;
  // A malformed id is the same 404 as an unknown one — never a raw database
  // error (the manual-reversal route's own guard, same reasoning).
  if (!isUuid(id)) return NextResponse.json({ error: "entry_not_found" }, { status: 404 });
  const { locations } = await accessibleLocationsFor(session);
  const locationIds = locations.map(location => location.id);
  // Opt in: existing statement and fixed-asset callers keep their compact response.
  if (_request.nextUrl?.searchParams.get("voucher") === "1") {
    const entry = await readPostedVoucher(session.businessId, id, locationIds);
    if (!entry) return NextResponse.json({ error: "entry_not_found" }, { status: 404 });
    return NextResponse.json({ entry }, { headers: { "Cache-Control": "private, no-store" } });
  }
  const { rows } = await query<EntryRow>(
    `SELECT je.id, je.entry_date::text AS entry_date, je.memo, je.source_type, je.source_id,
            l.name AS location_name, u.full_name AS created_by_name,
            je.posted_at::text AS posted_at, je.reverses_entry_id, je.reversed_at::text AS reversed_at
       FROM journal_entries je
       LEFT JOIN locations l ON l.id = je.location_id
       LEFT JOIN users u ON u.id = je.created_by
      WHERE je.business_id = $1 AND je.id = $2
        AND (je.location_id IS NULL OR je.location_id = ANY($3::uuid[]))`,
    [session.businessId, id, locationIds],
  );
  if (!rows[0]) return NextResponse.json({ error: "entry_not_found" }, { status: 404 });

  const { rows: lines } = await query<LineRow>(
    `SELECT jl.id, jl.account_id, a.code AS account_code, a.name AS account_name,
            jl.financial_account_id, fa.name AS financial_account_name, fa.bank_name, fa.terminal_number,
            jl.debit::text AS debit, jl.credit::text AS credit
       FROM journal_lines jl
       JOIN accounts a ON a.id = jl.account_id
       LEFT JOIN financial_accounts fa ON fa.id = jl.financial_account_id AND fa.business_id = a.business_id
      WHERE jl.entry_id = $1
      ORDER BY jl.id`,
    [id],
  );

  const entry = rows[0];
  return NextResponse.json({
    entry: {
      id: entry.id,
      entryDate: entry.entry_date,
      memo: entry.memo,
      sourceType: entry.source_type,
      sourceId: entry.source_id,
      locationName: entry.location_name,
      createdByName: entry.created_by_name,
      postedAt: entry.posted_at,
      reversesEntryId: entry.reverses_entry_id,
      reversedAt: entry.reversed_at,
      lines: lines.map((l) => ({
        id: l.id,
        accountId: l.account_id,
        accountCode: l.account_code,
        accountName: l.account_name,
        financialAccount: l.financial_account_id && l.financial_account_name ? {
          id: l.financial_account_id, name: l.financial_account_name,
          bankName: l.bank_name, terminalNumber: l.terminal_number,
        } : null,
        debit: Number(l.debit),
        credit: Number(l.credit),
      })),
    },
  });
});
