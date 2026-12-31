"use client";

import { useState } from "react";
import { JalaliDatePicker } from "@/app/dashboard/jalali-date-picker";
import { V18Button, V18Field } from "@/app/dashboard/v18/v18-ui";

export function IncomeDates({ href, from, to, timeZone }: {
  href: string; from: string; to: string; timeZone: string;
}) {
  const [start, setStart] = useState(from);
  const [end, setEnd] = useState(to);
  return (
    <form action={href} method="get" className="flex flex-wrap items-end gap-3">
      <input type="hidden" name="from" value={start} />
      <input type="hidden" name="to" value={end} />
      <V18Field label="از تاریخ" htmlFor="income-from">
        <JalaliDatePicker id="income-from" value={start} onChange={setStart} clearable={false} timeZone={timeZone} />
      </V18Field>
      <V18Field label="تا تاریخ" htmlFor="income-to" error={start > end ? "تاریخ پایان نباید پیش از شروع باشد." : undefined}>
        <JalaliDatePicker id="income-to" value={end} onChange={setEnd} clearable={false} timeZone={timeZone} />
      </V18Field>
      <V18Button type="submit" variant="primary" disabled={!start || !end || start > end}>نمایش درآمدها</V18Button>
    </form>
  );
}
