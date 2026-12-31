# Income register: ledger contract and read-only preflight (#1331 / ESH-164)

`/accounting/income` belongs to **فروش و درآمد → درآمدها**, not to the receipt drawer or a new ledger. The unit of observation is a **posted journal line** on a revenue account, not an order, tender, customer balance, or archived invoice. A voucher can legitimately have several income lines. Distinguish them by line ID, not by source ID. Do not join a many-item invoice to the posting and sum the resulting copies.

## Reconciliation target

Use `getProfitAndLoss` in `src/lib/reports-service.ts` for the same business, authorized branch and **inclusive entry dates**. Compare revenue, not net profit. The control is `v_ledger_by_account` (migration `0297_carry_forward_snapshot.sql`):

- Use the tenant's actual `accounts.type = 'revenue'`, including archived accounts with movement, custom codes and contra accounts. Use the same `notCarryForwardSnapshotSql` predicate for journal-line reads. Keep unknown sources, manual corrections and each reversal on its own date. No assumed journal status, active-account test, account prefix or source allow-list.
- For each account, sum base Rial credits minus debits, including negative results. Never flip a contra line twice. Preserve exact decimal text across the wire, and use integer arithmetic before formatting. Do not aggregate the visible page or the displayed Toman amounts. The standard statement converts totals to `Number`; use the SQL control below as the exact reference beyond safe integers.
- Distinguish the **standard** statement from the all-branch **operational** dashboard (`ledger-reports-service.ts`). The latter explicitly excludes fiscal closings by source or posting kind. Standard P&L includes them. At year-end, present or reconcile the closing movement separately rather than presenting it as a new sale. A fiscal carry-forward snapshot is never a new earning.
- Apply `reports.view` and the live report-branch decision from `report-scope-service.ts`, not just tenant RLS. A branch has no claim on unassigned journals or an inaccessible branch. No assignment means denial, not consolidation. Destination permissions still apply to source documents and journal detail; a source label is not an access grant. Don't put party names, unrestricted memos or inferred source URLs into an unauthorized fallback.

## Posting audit at the implementation baseline

The examples below are **defaults, not a filter or a tenant classification migration**. Paths are relative to `src/lib/`. For labels use `ledger-source-labels.ts`; an unresolved reference must remain visibly unclassified.

| Event | Evidence and register treatment |
| --- | --- |
| Order / imported web order already posted by the order pipeline | `ledger.ts`, `ledger-service.ts`, `payment-service.ts`: preserve 4310 dine-in, 4320 takeaway, 4330 delivery and historical 4300. Count the revenue leg, not a second payment or web order. A split tender does not split recognized sales again. |
| Trade, retail and service | `coa-template.ts`, `retail-invoice-service.ts`, `trade-goods-posting-rules.ts`, `service-posting-rules.ts`: keep the actual industry account, including service, project and agency codes. Reimbursable pass-through on 1270 is an asset, not a sale. Never add checkout discounts back to already-net sales. |
| Returns, voids, discounts and corrections | `customer-return-service.ts`, `retail-invoice-void-service.ts`, `fashion-consignment-posting-rules.ts`, `coa-template.ts`: 4400 and 4350 are contra revenue. A credit back to 4400 can be a reclassification; don't apply absolute value or re-subtract the refund from the order. |
| Warehouse, installment and gift card | `warehouse-document-service.ts`, `retail-warehouse-document-service.ts`, `installments-service.ts`, `promotions-posting-rules.ts`: 4900 is shared. Only the posted receipt gain, receivable interest or earned breakage is income. Card issuance, principal and collections are not. 4900 alone cannot identify rent, interest, or a particular payer. |
| Inventory, asset and FX gains | `retail-stock-posting-rules.ts`, `fixed-assets-service.ts`, `multicurrency-service.ts`: distinguish count gain (4910), disposal gain (4920), settlement (4930) and revaluation (4935). Do not use gross sale proceeds or translate foreign amounts again. |
| VAT, tips, advances, owner contributions, loans, bank transfers, platform settlement and A/R collections | `coa-template.ts`, `ledger-service.ts`, `ar-service.ts`: non-revenue legs do not enter the register. In particular 2400 is tips payable, 1230 a platform receivable and 5650 commission expense. Neither cash collected nor profit is a synonym for revenue. |

## First release boundary

The read-only register sits behind the Accounting `ledger` entitlement and requires both `ledger.view` and `reports.view`. It is not the standalone Reporting workspace. The range is at most 366 inclusive days; totals always cover the selected branch and range, not just the current page. Company-wide closing entries without a branch are outside this register and the standard branch P&L. Source links are supplemental: an order link is shown only when the user can open the orders workspace and the order belongs to the same branch and tenant.

## Repeatable preflight (isolated test database only)

Use a tenant-scoped fixture session with the same authorized branch and reporting period as the register. The following is a read-only, parameterized control query, not a migration or a production command. Bind `$1` to the authenticated business, `$2` to the verified location, and `$3` / `$4` to the first and last document dates.

```sql
SELECT account_id, account_code, SUM(credit) AS credits, SUM(debit) AS debits,
       SUM(credit) - SUM(debit) AS recognized_rial
FROM v_ledger_by_account
WHERE business_id = $1 AND location_id = $2
  AND entry_date BETWEEN $3::date AND $4::date
  AND account_type = 'revenue'
GROUP BY account_id, account_code
ORDER BY account_code, account_id;
```

1. In a disposable fixture, post a 1,000 Rial sale with 100 Rial VAT and 20 Rial tip on top. Collect the 1,120 Rial receivable later. Add a 200 Rial debit to returns and a separate 70 Rial interest credit. Expected recognition: **870 Rial**, including **800 Rial net sales**. The collection by itself has zero effect. A subsequent reversal of the interest reduces recognition by 70 on the reversal date only. These are sample postings, not a configured tax rate.
2. Repeat with split lines, an archived account, unknown source, reversed discount, empty range, and more than a page. Compare every account across all pages against the control, then sum once. Include a large value above 9,007,199,254,740,991 Rial. Document closing effects and compare identical date cutoffs. No production data is needed.
3. Try another business and branch, an unassigned journal, a revoked assignment, a report-only user and a user without the read permission. Check direct URLs as well as navigation. Foreign records, totals, identifiers and source links must not leak. Historical archive rows without posted ledger effects never enter the control.
4. Capture anonymized period, branch scope, per-account differences, exact candidate SHA and check results. Require zero unexplained differences before enabling any writes. This is a verification plan, not evidence that a tenant tie-out has run.

## Later gates

No second balance store or historical rewrite. Before enabling voucher writes, require tenant rollout controls, auditable eligibility and attribution, existing fiscal locks, configured VAT, supported evidence, `ledger.approve`, exact-once posting and linked reversal under concurrent and offline retries. Keep attribution without reliable item evidence unclassified. Roll back this read-only surface by reverting its navigation, route and reader together; nothing should need unposting.
