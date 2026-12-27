// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
    fireEvent.click(slot);
    expect(slot.getAttribute("aria-pressed")).toBe("true");
    expect(submit.disabled).toBe(false);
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
