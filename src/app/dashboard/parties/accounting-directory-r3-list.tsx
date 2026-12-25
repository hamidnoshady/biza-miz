"use client";

import { useMemo, useState } from "react";
import { CheckCircle2Icon, LayoutGridIcon, PhoneOffIcon, TableIcon, UsersIcon, WalletIcon } from "lucide-react";
import { DataTable, DataTableBody, DataTableHead, DataTableRow, Td, Th } from "@/app/dashboard/data-table";
import { EmptyState, StatusBadge } from "@/app/dashboard/page-chrome";
import { V18IconButton, V18Kpi } from "@/app/dashboard/v18/v18-ui";
import { PARTY_ROLE_LABELS, partyRoles } from "@/lib/parties";
import { formatPersianNumber, toPersianDigits } from "@/lib/digits";
import { formatPhoneDisplay } from "@/lib/phone";
import type { PartyListRow } from "./parties-section";
import styles from "./accounting-directory-r3.module.css";

type BalanceFor = (party: PartyListRow) => number | undefined;
const numberText = formatPersianNumber;
const labels = { name: "نام شخص", role: "نقش", phone: "تلفن", balance: "ماندهٔ دریافتنی", status: "وضعیت" };
type SortColumn = keyof typeof labels;
const collator = new Intl.Collator("fa", { numeric: true });

function roleLabels(party: PartyListRow, vendor: boolean) {
  return partyRoles(party.roles, party.role)
    .map((role) => role === "Supplier" && vendor ? "فروشنده" : PARTY_ROLE_LABELS[role]);
}

export function DirectoryMetrics({ rows, total, balanceFor, showBalance }: {
  rows: PartyListRow[] | null;
  total: number;
  balanceFor: BalanceFor;
  showBalance: boolean;
}) {
  return (
    <section className={styles.metrics} aria-label="خلاصهٔ فهرست اشخاص" aria-busy={rows === null}>
      <V18Kpi label="کل نتایج" value={rows ? numberText(total) : "—"} icon={UsersIcon} hint="همهٔ صفحات با فیلترهای جاری" />
      <V18Kpi label="اشخاص فعال" value={rows ? numberText(rows.filter((party) => party.status !== false).length) : "—"} icon={CheckCircle2Icon} hint="در این صفحه" />
      {showBalance ? <V18Kpi label="دارای ماندهٔ دریافتنی" value={rows?.some((party) => balanceFor(party) !== undefined) ? numberText(rows.filter((party) => Boolean(balanceFor(party))).length) : "—"} icon={WalletIcon} hint="در این صفحه" /> : null}
      <V18Kpi label="بدون تلفن" value={rows ? numberText(rows.filter((party) => !party.phone).length) : "—"} icon={PhoneOffIcon} hint="در این صفحه" />
    </section>
  );
}

export function DirectoryR3List({ rows, showBalance, balanceFor, formatMoney, vendor, onProfile }: {
  rows: PartyListRow[];
  showBalance: boolean;
  balanceFor: BalanceFor;
  formatMoney: (amount: number) => string;
  vendor: boolean;
  onProfile: (party: PartyListRow) => void;
}) {
  const [cardMode, setCardMode] = useState(false);
  const [missingPhone, setMissingPhone] = useState(false);
  const [nonzero, setNonzero] = useState(false);
  const [sort, setSort] = useState<{ key: SortColumn; descending: boolean } | null>(null);
  const balanceAvailable = showBalance && rows.some((party) => balanceFor(party) !== undefined);
  const sortKey = !showBalance && sort?.key === "balance" ? null : sort?.key;
  const descending = sort?.descending ?? false;
  const columns: SortColumn[] = showBalance ? ["name", "role", "phone", "balance", "status"] : ["name", "role", "phone", "status"];
  const visible = useMemo(() => {
    const filtered = rows.filter((party) => (!missingPhone || !party.phone) && (!balanceAvailable || !nonzero || Boolean(balanceFor(party))));
    if (!sortKey) return filtered;
    return filtered.sort((a, b) => {
      const comparison = sortKey === "name" ? collator.compare(a.displayName, b.displayName)
        : sortKey === "role" ? collator.compare(roleLabels(a, vendor).join("، "), roleLabels(b, vendor).join("، "))
        : sortKey === "phone" ? collator.compare(a.phone ?? "", b.phone ?? "")
        : sortKey === "status" ? Number(a.status !== false) - Number(b.status !== false)
        : (balanceFor(a) ?? 0) - (balanceFor(b) ?? 0);
      if (sortKey === "balance" && (balanceFor(a) === undefined) !== (balanceFor(b) === undefined)) {
        return balanceFor(a) === undefined ? 1 : -1;
      }
      return descending ? -comparison : comparison;
    });
  }, [balanceAvailable, balanceFor, descending, missingPhone, nonzero, rows, sortKey, vendor]);

  function value(column: SortColumn, party: PartyListRow) {
    if (column === "name") return <button type="button" className={styles.person} aria-label={`پروندهٔ ${party.displayName}`} onClick={() => onProfile(party)}>{party.displayName}</button>;
    if (column === "role") {
      const roles = roleLabels(party, vendor);
      return roles.length ? roles.map((role, index) => (
        <span key={role}>{index > 0 ? "، " : null}<span>{role}</span></span>
      )) : "—";
    }
    if (column === "phone") return party.phone ? (
      <a href={`tel:${party.phone}`} dir="ltr" className={styles.dial}>{toPersianDigits(formatPhoneDisplay(party.phone))}</a>
    ) : "ثبت نشده";
    if (column === "balance") {
      const amount = balanceFor(party);
      return amount === undefined ? "—" : (
        <bdi dir="ltr" className={styles.money}>{formatMoney(amount)}</bdi>
      );
    }
    return <StatusBadge dot tone={party.status === false ? "neutral" : "positive"}>{party.status === false ? "بایگانی" : "فعال"}</StatusBadge>;
  }

  return (
    <>
      <div className={styles.controls} role="group" aria-label="نمایش نتایج این صفحه">
        <span className={styles.hint}>فقط در این صفحه:</span>
        <label className={styles.toggle}><input type="checkbox" checked={missingPhone} onChange={(event) => setMissingPhone(event.target.checked)} />بدون تلفن</label>
        {balanceAvailable ? <label className={styles.toggle}><input type="checkbox" checked={nonzero} onChange={(event) => setNonzero(event.target.checked)} />دارای ماندهٔ دریافتنی</label> : null}
        <label className={styles.toggle}>
          <span className="sr-only">مرتب‌سازی این صفحه</span>
          <select value={sortKey ? `${sortKey}:${descending}` : ""} onChange={(event) => {
            const option = columns.find((column) => event.target.value.startsWith(`${column}:`));
            setSort(option ? { key: option, descending: event.target.value.endsWith(":true") } : null);
          }}>
            <option value="">مرتب‌سازی این صفحه</option>
            {columns.flatMap((column) => [false, true].map((reversed) => <option key={`${column}:${reversed}`} value={`${column}:${reversed}`}>{labels[column]} ({reversed ? "نزولی" : "صعودی"})</option>))}
          </select>
        </label>
        {missingPhone || nonzero || sortKey ? (
          <button type="button" className={styles.reset} onClick={() => {
            setMissingPhone(false);
            setNonzero(false);
            setSort(null);
          }}>پاک کردن فیلترهای صفحه</button>
        ) : null}
        <div className={styles.viewButtons}>
          <V18IconButton icon={TableIcon} label="نمای جدول" aria-pressed={!cardMode} onClick={() => setCardMode(false)} />
          <V18IconButton icon={LayoutGridIcon} label="نمای کارت" aria-pressed={cardMode} onClick={() => setCardMode(true)} />
        </div>
      </div>
      {!visible.length ? <EmptyState>در این صفحه شخصی با این فیلترها پیدا نشد.</EmptyState> : null}
      {visible.length > 0 && !cardMode ? (
        <DataTable caption="فهرست اشخاص" frame={false} className={styles.desktop} tableClassName={styles.table}>
          <DataTableHead>
            {columns.map((column) => (
              <Th key={column} numeric={column === "balance"} className={column === "balance" ? styles.amountColumn : undefined} aria-sort={sortKey === column ? (descending ? "descending" : "ascending") : undefined}>
                <button type="button" className={styles.sort} onClick={() => setSort({ key: column, descending: sortKey === column && !descending })}>
                  {labels[column]} <span aria-hidden="true">{sortKey !== column ? "↕" : descending ? "↓" : "↑"}</span>
                </button>
              </Th>
            ))}
          </DataTableHead>
          <DataTableBody>
            {visible.map((party) => (
              <DataTableRow key={party.id} onClick={() => onProfile(party)}>
                {columns.map((column) => (
                  <Td key={column} numeric={column === "balance"}>{value(column, party)}</Td>
                ))}
              </DataTableRow>
            ))}
          </DataTableBody>
        </DataTable>
      ) : null}
      {visible.length > 0 ? (
        <ul className={`${styles.rows} ${cardMode ? styles.cardsOnDesktop : ""}`} aria-label="فهرست اشخاص">
          {visible.map((party) => (
            <li key={party.id} className={styles.row}>
              <div className={styles.name}>{value("name", party)}</div>
              <div className={styles.roles}>{value("role", party)}</div>
              <div className={styles.phone}>{value("phone", party)}</div>
              <div className={styles.rowFacts}>
                {showBalance ? <span aria-label={labels.balance}>{value("balance", party)}</span> : null}
                {value("status", party)}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
