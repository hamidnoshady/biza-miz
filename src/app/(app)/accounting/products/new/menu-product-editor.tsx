"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { V18Alert, V18Button, V18Panel } from "@/app/dashboard/v18/v18-ui";
import { V18FormPageSkeleton, V18PageHeader } from "@/app/dashboard/v18/v18-page";
import { useResourceIdentityGeneration } from "@/app/dashboard/resource-identity";
import { api } from "@/app/dashboard/ui";
import { toRestaurantMenu, type MenuTreePayload, type RestaurantMenuData } from "@/lib/restaurant-menu";
import { ItemSheet } from "../../menu/item-sheet";
import { PriceChangeDialog } from "../../menu/price-change-dialog";
import { menuErrorMessage } from "../../menu/menu-errors";
import type { Runner } from "../../menu/menu-workspace";

/** Use the POS form and its separate audited price writer, never an inventory item. */
export function MenuProductEditor({ id, canEdit = true }: { id?: string; canEdit?: boolean }) {
  const generation = useResourceIdentityGeneration();
  return <MenuEditor key={`${generation}:${id ?? "new"}`} id={id} canEdit={canEdit} />;
}

function MenuEditor({ id, canEdit }: { id?: string; canEdit: boolean }) {
  const [data, setData] = useState<RestaurantMenuData | null>(null);
  const [sheet, setSheet] = useState(true);
  const [price, setPrice] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [reload, setReload] = useState(0);
  const inFlight = useRef(false);
  const item = data?.items.find((entry) => entry.id === id) ?? null;

  useEffect(() => {
    const controller = new AbortController();
    void api<MenuTreePayload>("/api/menu", { signal: controller.signal }).then((response) => {
      if (controller.signal.aborted) return;
      if (!response.ok) throw new Error();
      setData(toRestaurantMenu(response.data));
    }).catch(() => {
      if (!controller.signal.aborted) setError("بارگیری منو انجام نشد. دوباره تلاش کنید.");
    });
    return () => controller.abort();
  }, [reload]);

  const run: Runner = async <T extends Record<string, unknown>>(fn: () => Promise<{ ok: boolean; data: T }>) => {
    if (inFlight.current) return { ok: false, error: "درخواست قبلی هنوز در حال انجام است.", data: {} as T };
    inFlight.current = true;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const result = await fn();
      if (!result.ok) {
        const message = menuErrorMessage(typeof result.data.error === "string" ? result.data.error : undefined);
        setError(message);
        return { ...result, error: message };
      }
      setReload((value) => value + 1);
      setNotice("تغییرات منو ذخیره شد.");
      return result;
    } catch {
      const message = "ارتباط با سرور برقرار نشد. دوباره تلاش کنید.";
      setError(message);
      return { ok: false, error: message, data: {} as T };
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  if (!data && !error) return <V18FormPageSkeleton />;
  return (
    <div className="v18-surface-root">
      <div className="v18-page-content">
        <V18PageHeader title={!id ? "افزودن آیتم منو" : canEdit ? "ویرایش آیتم منو" : "جزئیات آیتم منو"} description={item?.name} />
        <V18Panel title="مدیریت آیتم منو" description="قیمت فروش فقط از طریق فرم تغییر قیمت و ثبت در تاریخچه تغییر می‌کند.">
          <div className="space-y-4">
            {error ? <V18Alert tone="danger" title={error} /> : null}
            {notice ? <p role="status" className="v18-muted text-sm">{notice}</p> : null}
            {data && id && !item ? <V18Alert tone="warn" title="آیتم منو در این شعبه پیدا نشد." /> : null}
            <div className="flex flex-wrap gap-2">
              {data && (!id || item) && <V18Button variant="primary" disabled={busy} onClick={() => setSheet(true)}>{!id ? "افزودن آیتم" : canEdit ? "ویرایش آیتم" : "مشاهدهٔ آیتم"}</V18Button>}
              {canEdit && item && <V18Button disabled={busy} onClick={() => setPrice(true)}>تغییر قیمت</V18Button>}
              {error && <V18Button onClick={() => { setError(""); setReload((value) => value + 1); }}>تلاش دوباره</V18Button>}
              <Link className="v18-btn" href="/accounting/menu">مدیریت منو و افزودنی‌ها</Link>
              <Link className="v18-btn" href="/accounting/products">بازگشت به محصولات</Link>
            </div>
          </div>
        </V18Panel>
        {sheet && data && (!id || item) && <ItemSheet mode={id ? "edit" : "create"} item={item} initialFocusAddons={false} data={data} canEdit={canEdit} busy={busy} run={run}
          onClose={() => setSheet(false)} onCreated={(createdId) => window.location.replace(`/accounting/products/${encodeURIComponent(createdId)}`)} onChangePrice={() => setPrice(true)} />}
        {canEdit && price && item && <PriceChangeDialog item={item} busy={busy} run={run} onClose={() => setPrice(false)} onNotice={setNotice} />}
      </div>
    </div>
  );
}
