---
name: accounting
description: "Review accounting reports, accounts, journal entries, AR and AP, expenses, reconciliation, assets, payroll and period readiness."
---

# Review accounting reports

Apply the [shared workflow rules](../README.md). When the connection is unverified, begin with [Bizamiz tenant setup](../bizamiz-start/SKILL.md).

## Books and balances

Tools to use when available: `list_reports`, `run_report`, `list_accounts`, `get_account_statement`, `list_journal_entries`.

Discover the report and its date parameters, resolve accounts and branch, and present totals and drill-down evidence. Use the live canonical report for trial balance, balance sheet or P&L when advertised.

## Journals and expenses

Tools to use when available: `list_manual_journal_drafts`, `write_journal_draft`, `list_expenses`, `get_expense`, `write_expense`, `write_journal_draft_approve`, `write_journal_entry_reverse`.

Identify the record or validate balanced debit and credit lines before drafting. Treat approve/post/reverse as independent actions with their native approvals. Verify status and journal identity.

## Receivables and payables

Tools to use when available: `get_ar_aging`, `get_ap_upcoming`, `list_receipts`, `list_payments`, `write_ar_receipt_record`, `write_ap_payment_record`.

Use aging and party lookup to find outstanding balances. Verify exact customer or supplier, amount, unit, date and method before requesting a receipt or payment; report the pending approval accurately.

## Cheques and installments

Tools to use when available: `list_cheques`, `write_cheque_create`, `write_cheque_transition`, `list_installment_plans`, `write_installment_plan_create`, `write_installment_item_pay`.

Review due dates and current state. Resolve the exact instrument or plan and preview status or value changes before submitting.

## Reconciliation

Tools to use when available: `list_reconciliations`, `get_unreconciled_bank_lines`, `write_reconciliation_create`, `write_reconciliation_line_clear`, `write_reconciliation_complete`.

Match explicit statement lines to the accounting record. Show unresolved amounts separately. Submit only reviewed matches and use native approval for completion.

## Payroll and fixed assets

Tools to use when available: `get_payroll_summary`, `list_payroll_runs`, `list_payroll_advances`, `write_payroll_run_accrue`, `write_payroll_run_pay`, `list_fixed_assets`, `write_fixed_asset_create`, `write_fixed_asset_depreciate`.

Ask for the period or asset and limit personal details. Preview accrual, payment or depreciation independently; report the business approval state.

## Fiscal readiness and tax review

Tools to use when available: `list_fiscal_years`, `get_fiscal_readiness`, `get_vat_liability`, `write_fiscal_period_set_status`, `write_fiscal_year_close`.

Read current readiness and balances before proposing period changes. Carry-forward, opening balances, tax-provider submission and other unavailable functions go to their Bizamiz screen.
