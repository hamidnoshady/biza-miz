// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PublicAppointment } from "./public-appointment";
import type { DaySlots } from "@/app/appointment-ui";

const token = "5".repeat(64);
const receipt = "a".repeat(64);
const day = "2026-12-27";
const startsAt = `${day}T05:45:00.000Z`;
const endsAt = `${day}T06:15:00.000Z`;
const base: DaySlots = {
  branch:"شعبهٔ مرکزی", zone:"Asia/Tehran", today:day, day,
  service:{label:"مشاوره",price:900000,duration:30,cutoff:30,move:true,cancel:true,lead:60,requireResource:false},choices:[],
  slots:[{startsAt,endsAt,resourceId:"",label:"09:15"}],booking:null,
};
const json = (body:unknown) => new Response(JSON.stringify(body),{headers:{"Content-Type":"application/json"}});

afterEach(()=>{cleanup(); vi.unstubAllGlobals(); window.history.replaceState({},"","/");});

describe("public appointment screen",()=>{
  it("keeps the public screen Persian/RTL and shows server slots and integer Rial",async()=>{
    vi.stubGlobal("fetch",vi.fn().mockResolvedValue(json(base)));
    render(<PublicAppointment token={token}/>);
    expect((await screen.findByRole("heading",{name:"مشاوره"})).closest("main")?.dir).toBe("rtl");
    expect(screen.getByText(/۹۰۰٬۰۰۰ ریال/)).toBeTruthy();
    const slot = screen.getByRole("button",{name:"۰۹:۱۵"});
    const submit = screen.getByRole<HTMLButtonElement>("button",{name:"ثبت درخواست"});
    expect(submit.disabled).toBe(true);
    expect(slot.getAttribute("aria-pressed")).toBe("false");
    expect(slot.querySelector('[aria-hidden="true"]')).toBeNull();
    fireEvent.click(slot);
    expect(slot.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button",{name:"۰۹:۱۵"})).toBe(slot);
    expect(slot.querySelector('span[aria-hidden="true"]')?.textContent).toBe("✓");
    expect(submit.disabled).toBe(false);
  });
  it("keeps the calendar, draft and focus through a keyboard day change, error and retry",async()=>{
    const user = userEvent.setup();
    const nextDay = "2026-12-28";
    let rejectDay!: (reason: Error) => void;
    const pendingDay = new Promise<Response>((_,reject)=>{rejectDay=reject;});
    const fetch = vi.fn().mockResolvedValueOnce(json(base)).mockReturnValueOnce(pendingDay)
      .mockResolvedValueOnce(json({...base,day:nextDay,slots:[{startsAt:`${nextDay}T06:15:00.000Z`,
        endsAt:`${nextDay}T06:45:00.000Z`,resourceId:"",label:"09:45"}]}));
    vi.stubGlobal("fetch",fetch);
    render(<PublicAppointment token={token}/>);
    fireEvent.click(await screen.findByRole("button",{name:"۰۹:۱۵"}));
    const form = screen.getByRole("form",{name:"درخواست نوبت"});
    const trigger = screen.getByLabelText("روز نوبت");
    const name = screen.getByLabelText<HTMLInputElement>("نام و نام خانوادگی");
    const phone = screen.getByLabelText<HTMLInputElement>("شمارهٔ همراه");
    const submit = screen.getByRole<HTMLButtonElement>("button",{name:"ثبت درخواست"});
    fireEvent.change(name,{target:{value:"مریم"}});
    fireEvent.change(phone,{target:{value:"09123456789"}});
    expect(submit.disabled).toBe(false);

    trigger.focus();
    await user.keyboard("{Enter}");
    const calendar = screen.getByRole("dialog",{name:"انتخاب تاریخ شمسی"});
    expect(document.activeElement).toBe(within(calendar).getByRole("button",{pressed:true}));
    await user.tab();
    await user.keyboard("{Enter}");
    expect(fetch).toHaveBeenNthCalledWith(2,`/api/book/${token}?day=${nextDay}`,expect.anything());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("form",{name:"درخواست نوبت"})).toBe(form);
    expect(screen.getByLabelText("روز نوبت")).toBe(trigger);
    expect(document.activeElement).toBe(trigger);
    expect(name.value).toBe("مریم");
    expect(phone.value).toBe("09123456789");
    expect(screen.getByText("در حال دریافت زمان‌های آزاد…").getAttribute("role")).toBe("status");
    expect(screen.queryByRole("button",{name:"۰۹:۱۵"})).toBeNull();
    expect(submit.disabled).toBe(true);
    fireEvent.submit(form);
    expect(fetch).toHaveBeenCalledTimes(2);

    rejectDay(new Error("network"));
    expect((await screen.findByRole("alert")).textContent).toContain("اینترنت را بررسی کنید");
    expect(document.activeElement).toBe(trigger);
    expect(screen.queryByText(/برای این روز زمان آزادی نیست/)).toBeNull();
    expect(screen.queryByRole("button",{name:"۰۹:۱۵"})).toBeNull();
    expect(submit.disabled).toBe(true);
    fireEvent.submit(form);
    expect(fetch).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("button",{name:"تلاش دوباره"}));
    const nextSlot = await screen.findByRole("button",{name:"۰۹:۴۵"});
    expect(screen.getByText("۱ زمان آزاد پیدا شد.").getAttribute("role")).toBe("status");
    expect(screen.getByRole("form",{name:"درخواست نوبت"})).toBe(form);
    expect(document.activeElement).toBe(trigger);
    expect(name.value).toBe("مریم");
    expect(phone.value).toBe("09123456789");
    expect(nextSlot.getAttribute("aria-pressed")).toBe("false");
    expect(submit.disabled).toBe(true);
  });

  it.each([
    {action:"تغییر زمان",title:"انتخاب زمان جدید",tabs:3},
    {action:"لغو نوبت",title:"لغو نوبت",tabs:2},
  ])("moves keyboard focus into $title and returns it to $action",async({action,title,tabs})=>{
    window.history.replaceState({},"",`/#${receipt}`);
    const bookingStart = Date.now()+7*86_400_000;
    const fetch = vi.fn().mockResolvedValue(json({...base,booking:{status:"confirmed",
      startsAt:new Date(bookingStart).toISOString(),endsAt:new Date(bookingStart+30*60_000).toISOString(),version:2,label:"مشاوره",price:900000}}));
    vi.stubGlobal("fetch",fetch);
    const user = userEvent.setup();
    render(<PublicAppointment token={token}/>);
    const trigger = await screen.findByRole("button",{name:action});
    trigger.focus();
    await user.keyboard("{Enter}");
    const form = screen.getByRole("form",{name:title});
    expect(document.activeElement).toBe(form);
    for (let i=0;i<tabs;i++) await user.tab();
    expect(document.activeElement).toBe(within(form).getByRole("button",{name:"بازگشت"}));
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("form",{name:title})).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("recovers from offline and explains a full day",async()=>{
    const fetch = vi.fn().mockRejectedValueOnce(new Error("network")).mockResolvedValue(json({...base,slots:[]}));
    vi.stubGlobal("fetch",fetch);
    render(<PublicAppointment token={token}/>);
    expect((await screen.findByRole("alert")).textContent).toContain("اینترنت را بررسی کنید");
    fireEvent.click(screen.getByRole("button",{name:"تلاش دوباره"}));
    expect(await screen.findByText(/برای این روز زمان آزادی نیست/)).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("uses a private header rather than putting the receipt in the API URL and shows a cancelled state",async()=>{
    window.history.replaceState({},"",`/#${receipt}`);
    const fetch = vi.fn().mockResolvedValue(json({...base,booking:{status:"cancelled",startsAt,endsAt,version:2,label:"مشاوره",price:900000}}));
    vi.stubGlobal("fetch",fetch);
    render(<PublicAppointment token={token}/>);
    expect(await screen.findByRole("heading",{name:"لغو شده"})).toBeTruthy();
    expect(screen.queryByRole("button",{name:"لغو نوبت"})).toBeNull();
    await waitFor(()=>expect(fetch).toHaveBeenCalledWith(`/api/book/${token}?`,expect.objectContaining({headers:{"X-Appointment-Receipt":receipt}})));
  });
});
