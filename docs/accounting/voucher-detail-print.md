# View and print an individual accounting voucher (#1320)

In **دفتر اسناد**, filter by book, business date or number/description, then use **مشاهده سند** on a row. The standalone document is at `/accounting/entries?entry=<journal-entry-id>` and does not depend on the first page of the journal or its current filters. **بازگشت به دفتر اسناد** restores the register's book, date range and search (not its loaded pages). A journal reader returns to the journal and its filters. No return address is accepted from an external site.

The document shows the formal number, book and Jalali fiscal year, external reference, source, business date, description, branch and project. The audit records the proposal, approval, posting and reversal as separate events. A missing actor or timestamp is shown as missing, not inferred. Ledger lines and their totals are shown in exact Rial, even when other screens display Toman. Foreign amounts, when present, are shown in the transaction currency's stored minor units. Summary vouchers remain separate aggregates; their source rows can open an individual voucher but a summary itself is not a journal posting.

## Attachments and access

- The individual detail requires `ledger.view`, the current business and a branch the member can access. A missing or inaccessible document returns the same not-found result. The compact statement/asset drill-down keeps its response shape, with the same branch check. Expense detail also enforces branch access with or without query parameters.
- Manual voucher evidence is read separately through the journal-evidence endpoint. Its branch and Media Library permissions apply to the list, preview and download. An unavailable index is reported as unavailable, not empty. Seeing a voucher does not grant access to its files.
- Operational attachments stay with their owning document. The voucher links to the source rather than copying its evidence or granting access to a file. Food-service purchases open the receipt, supplier returns show their reason and amount with the original purchase, and warehouse receipts and issues open the document drawer. The source module still enforces its own permissions and active branch. Reversal links point to the actual counterpart where visible.

## Printing

**چاپ سند** opens the browser print dialog using the business's accounting-document print setting (#815). Use the browser's **Save as PDF** to save a copy. The portrait A4 sheet runs right to left, repeats the line table header on later pages, and contains the business identity and logo (when configured), voucher metadata, exact totals, audit, reversal reference and the authorized evidence index. It does not print the application, buttons or file links. The index lists attachments; it does not include the attachment contents.

## Release verification

- Open a filtered voucher register on phone and desktop, select a document with Tab and Enter, and use the return link. Open the direct URL for an older entry that is not on the journal's first page. Check original/reversal navigation and a source-owned attachment link.
- On an unreversed manual document, open the left-side reversal drawer. Escape closes the Jalali calendar first and the drawer second, restoring focus. Cancel must post nothing. Confirm once on a disposable fixture and check that the new reversal opens with the same return context.
- Compare a voucher with large Rial amounts against the print preview. Use a multi-page voucher to verify A4 portrait, right-to-left alignment, repeated headers and intact totals. Check absent and configured logos, authorized and restricted evidence, and disabled accounting-document printing.
- Verify that another tenant's document ID and a document in an inaccessible branch are indistinguishable from a missing ID. Verify a ledger viewer without Media Library access can read an allowed voucher but sees neither evidence metadata nor file links.
- Application and print checks should use the same tested build. The prior B1 PostgreSQL results cover draft/posted evidence and tenant reset cleanup, not these new detail/print surfaces.
