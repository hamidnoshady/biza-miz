import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { PERMISSIONS } from "./permissions";
import { appointmentBody, appointmentResponse, staffAppointmentScope } from "./crm-appointment-http";

const {getSession,access,location,available,operational} = vi.hoisted(()=>({
  getSession:vi.fn(),access:vi.fn(),location:vi.fn(),available:vi.fn(),operational:vi.fn(),
}));
vi.mock("./auth",()=>({getSession}));
vi.mock("./member-access",()=>({memberAccessFor:access}));
vi.mock("./setup-state",()=>({resolveActiveLocationForUser:location}));
vi.mock("./app-availability-service",()=>({isAppAvailable:available}));
vi.mock("./service-activation/app-gate-service",()=>({isAppServiceOperational:operational}));
vi.mock("./db",()=>({withTenant:(_id:string,fn:()=>unknown)=>fn()}));

const host = "book.example.test";
const origin = `https://${host}`;
function request(body:string,from?:string,contentType="application/json") {
  return new NextRequest(`${origin}/api/book/test`,{method:"POST",headers:{host,"Content-Type":contentType,...(from ? {origin:from} : {})},body});
}

describe("appointment HTTP boundaries",()=>{
  it("accepts only bounded same-origin object JSON",async()=>{
    expect(await appointmentBody(request('{"action":"book"}',origin))).toEqual({action:"book"});
    await expect(appointmentBody(request("{}","https://other.example.test"))).rejects.toMatchObject({status:403});
    await expect(appointmentBody(request("{}"))).rejects.toMatchObject({status:403});
    await expect(appointmentBody(request("{}",origin,"text/plain"))).rejects.toMatchObject({status:415});
    await expect(appointmentBody(request("[]",origin))).rejects.toMatchObject({status:400});
    await expect(appointmentBody(request(JSON.stringify({name:"س".repeat(10000)}),origin))).rejects.toMatchObject({status:413});
  });
  it("marks responses no-store and prevents token referrers",async()=>{
    const response = await appointmentResponse(async()=>({ok:true}));
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
  });
  it("rejects missing permission, unavailable CRM and a fallback from an inaccessible branch",async()=>{
    getSession.mockResolvedValue(null);
    await expect(staffAppointmentScope()).rejects.toMatchObject({status:401});
    getSession.mockResolvedValue({businessId:"tenant",sub:"actor",locationId:"mine"});
    access.mockResolvedValue({permissions:new Set([PERMISSIONS.partiesView])});
    await expect(staffAppointmentScope()).rejects.toMatchObject({status:403});
    access.mockResolvedValue({permissions:new Set([PERMISSIONS.crmView,PERMISSIONS.crmManage,PERMISSIONS.partiesView])});
    available.mockResolvedValue(false);
    await expect(staffAppointmentScope()).rejects.toMatchObject({status:404});
    available.mockResolvedValue(true); operational.mockResolvedValue(true); location.mockResolvedValue({id:"mine"});
    await expect(staffAppointmentScope("foreign","write")).rejects.toMatchObject({status:403});
    await expect(staffAppointmentScope("mine","configure")).rejects.toMatchObject({status:403});
    await expect(staffAppointmentScope("mine","write")).resolves.toMatchObject({locationId:"mine",canConfigure:false});
  });
});
