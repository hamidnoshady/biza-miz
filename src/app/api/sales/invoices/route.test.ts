// @vitest-environment node

/**
 * POST /api/sales/invoices — the tender-parsing branch this route added for
 * split-payment support. `createRetailInvoice` and its own tender queue
 * (retail-tenders.ts) are exercised end-to-end by the DB integration suites
 * (integration/retail-split-payment.integration.test.ts and friends); this
 * file is about the HTTP boundary in front of them: what a malformed or
 * over-eager request body gets rejected with, and exactly what tenders array
 * a well-formed one hands to the service.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse, type NextRequest } from "next/server";
import * as auth from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import * as db from "@/lib/db";
import * as industryGuard from "@/lib/industry-guard";
import * as setupState from "@/lib/setup-state";
import * as businessDayService from "@/lib/business-day-service";
import * as invoiceService from "@/lib/retail-invoice-service";
import * as orderNumbers from "@/lib/order-number-service";
import * as outboxProducer from "@/lib/integrations/holoo/outbox-producer";

vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return {
    ...actual,
    requirePermission: vi.fn(),
    withTenantScope: (handler: (...args: never[]) => unknown) => handler,
  };
});

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return { ...actual, query: vi.fn(), getPool: vi.fn() };
});

vi.mock("@/lib/industry-guard", () => ({ getBusinessIndustry: vi.fn() }));
vi.mock("@/lib/setup-state", () => ({ resolveActiveLocation: vi.fn() }));
vi.mock("@/lib/business-day-service", () => ({ getBusinessDayStatus: vi.fn() }));
vi.mock("@/lib/integrations/holoo/outbox-producer", () => ({ enqueueHolooSaleForOrder: vi.fn() }));
vi.mock("@/lib/retail-invoice-service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/retail-invoice-service")>();
  return { ...actual, createRetailInvoice: vi.fn() };
});
vi.mock("@/lib/order-number-service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/order-number-service")>();
  return { ...actual, ensureOrderNumberLease: vi.fn() };
});

const fakeClient = { query: vi.fn().mockResolvedValue({ rows: [] }), release: vi.fn() };

function request(body: unknown): NextRequest {
  return { json: async () => body } as unknown as NextRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
  fakeClient.query.mockResolvedValue({ rows: [] });
  vi.mocked(auth.requirePermission).mockResolvedValue({
    session: { businessId: "biz-1", sub: "user-1" },
    error: null,
  } as never);
  vi.mocked(industryGuard.getBusinessIndustry).mockResolvedValue("accessories" as never);
  vi.mocked(setupState.resolveActiveLocation).mockResolvedValue({ id: "loc-1" } as never);
  vi.mocked(businessDayService.getBusinessDayStatus).mockResolvedValue(null as never);
  vi.mocked(db.getPool).mockReturnValue({ connect: async () => fakeClient } as never);
  vi.mocked(outboxProducer.enqueueHolooSaleForOrder).mockResolvedValue(undefined as never);
  vi.mocked(orderNumbers.ensureOrderNumberLease).mockResolvedValue({
    source: "sequence",
    remaining: null,
    renewed: false,
    error: null,
  });
  vi.mocked(invoiceService.createRetailInvoice).mockResolvedValue({
    orderId: "order-1",
    orderNumber: 1,
    total: "109000",
  } as never);
});

const ONE_LINE = [{ kind: "accessory", itemId: "item-1", quantity: "1", vatPercent: 9 }];

describe("POST /api/sales/invoices — tenders", () => {
  it("refuses an invoice with no tenders", async () => {
    const { POST } = await import("./route");
    const res = await POST(request({ lines: ONE_LINE, tenders: [] }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "no_payment" });
    expect(invoiceService.createRetailInvoice).not.toHaveBeenCalled();
  });

  it("refuses more than MAX_RETAIL_TENDERS slices", async () => {
    const { POST } = await import("./route");
    const tenders = Array.from({ length: 11 }, () => ({ method: "cash", amount: 1000 }));
    const res = await POST(request({ lines: ONE_LINE, tenders }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "too_many_tenders" });
  });

  it("refuses an unrecognised settlement method", async () => {
    const { POST } = await import("./route");
    const res = await POST(request({ lines: ONE_LINE, tenders: [{ method: "bitcoin", amount: 1000 }] }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_payment_method" });
  });

  it("refuses a zero or non-integer amount", async () => {
    const { POST } = await import("./route");
    const res = await POST(request({ lines: ONE_LINE, tenders: [{ method: "cash", amount: 0 }] }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_amount" });

    const res2 = await POST(request({ lines: ONE_LINE, tenders: [{ method: "cash", amount: 100.5 }] }));
    expect(res2.status).toBe(400);
    expect(await res2.json()).toEqual({ error: "invalid_amount" });
  });

  it("refuses a second tender that also omits its amount", async () => {
    const { POST } = await import("./route");
    const res = await POST(
      request({
        lines: ONE_LINE,
        tenders: [{ method: "cash" }, { method: "bank" }],
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "too_many_open_tenders" });
    expect(invoiceService.createRetailInvoice).not.toHaveBeenCalled();
  });

  it("refuses a reference over 120 characters", async () => {
    const { POST } = await import("./route");
    const res = await POST(
      request({ lines: ONE_LINE, tenders: [{ method: "cash", amount: 1000, reference: "x".repeat(121) }] }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "payment_reference_too_long" });
  });

  it("refuses a payment way whose settlement class disagrees with the tender's method", async () => {
    const { POST } = await import("./route");
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ settlement: "credit", requires_reference: false, is_active: true }],
    } as never);
    const res = await POST(
      request({ lines: ONE_LINE, tenders: [{ method: "cash", amount: 1000, paymentMethodId: "pm-1" }] }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_payment_method" });
  });

  it("refuses a tender on a way that requires a reference when none was sent", async () => {
    const { POST } = await import("./route");
    vi.mocked(db.query).mockResolvedValueOnce({
      rows: [{ settlement: "card", requires_reference: true, is_active: true }],
    } as never);
    const res = await POST(
      request({ lines: ONE_LINE, tenders: [{ method: "bank", amount: 1000, paymentMethodId: "pm-1" }] }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "payment_reference_required" });
  });

  it("passes exactly one bounded and one open tender through to createRetailInvoice, in order", async () => {
    const { POST } = await import("./route");
    const res = await POST(
      request({
        lines: ONE_LINE,
        tenders: [
          { method: "cash", amount: 50_000, reference: "  " },
          { method: "bank" },
        ],
      }),
    );
    expect(res.status).toBe(200);
    expect(invoiceService.createRetailInvoice).toHaveBeenCalledTimes(1);
    const [, input] = vi.mocked(invoiceService.createRetailInvoice).mock.calls[0];
    expect(input.tenders).toEqual([
      { method: "cash", amount: "50000", paymentMethodId: null, reference: null },
      { method: "bank", amount: undefined, paymentMethodId: null, reference: null },
    ]);
  });
});

describe("POST /api/sales/invoices — the permission pair and the request key (issue #913)", () => {
  it("demands BOTH halves of canUsePos — payments.take alone may not post an invoice", async () => {
    // payments.take answered first; the orders.create guard that follows is
    // the one the screen always had and this route never asked for.
    vi.mocked(auth.requirePermission)
      .mockResolvedValueOnce({
        session: { businessId: "biz-1", sub: "user-1" },
        error: null,
      } as never)
      .mockResolvedValueOnce({
        session: null,
        error: Response.json({ error: "forbidden" }, { status: 403 }),
      } as never);
    const { POST } = await import("./route");
    const res = await POST(request({ lines: ONE_LINE, tenders: [{ method: "cash", amount: 1000 }] }));
    expect(res.status).toBe(403);
    // The FIRST guard really was payments.take (and it passed) — the 403 is
    // orders.create's, in the position the POS page's canUsePos gates on.
    expect(auth.requirePermission).toHaveBeenNthCalledWith(1, PERMISSIONS.paymentsTake);
    expect(auth.requirePermission).toHaveBeenNthCalledWith(2, PERMISSIONS.ordersCreate);
    expect(invoiceService.createRetailInvoice).not.toHaveBeenCalled();
  });

  it("hands the till's stable clientRequestId to the service", async () => {
    const { POST } = await import("./route");
    const res = await POST(
      request({
        lines: ONE_LINE,
        tenders: [{ method: "cash", amount: 1000 }],
        clientRequestId: "req-123",
      }),
    );
    expect(res.status).toBe(200);
    const [, input] = vi.mocked(invoiceService.createRetailInvoice).mock.calls[0];
    expect(input.clientRequestId).toBe("req-123");
  });

  it("refuses an unusable key instead of dropping it — dropping it would double-sale", async () => {
    const { POST } = await import("./route");
    const res = await POST(
      request({
        lines: ONE_LINE,
        tenders: [{ method: "cash", amount: 1000 }],
        clientRequestId: " ".repeat(3),
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_client_request_id" });
    expect(invoiceService.createRetailInvoice).not.toHaveBeenCalled();
  });

  it("answers a same-key-different-payload retry with 409 request_conflict", async () => {
    vi.mocked(invoiceService.createRetailInvoice).mockRejectedValueOnce(
      new invoiceService.RetailRequestConflictError("conflict"),
    );
    const { POST } = await import("./route");
    const res = await POST(
      request({
        lines: ONE_LINE,
        tenders: [{ method: "cash", amount: 1000 }],
        clientRequestId: "req-123",
      }),
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "request_conflict" });
  });

  it("answers the unique-index race with the invoice that committed, not a 500", async () => {
    vi.mocked(invoiceService.createRetailInvoice).mockRejectedValueOnce(
      Object.assign(new Error("duplicate key"), {
        code: "23505",
        constraint: "uq_orders_location_client_request_id",
      }),
    );
    // readRetailInvoiceResultByRequestKey's own reads: the order lookup, its
    // header, then its lines.
    vi.mocked(db.query)
      .mockResolvedValueOnce({ rows: [{ id: "order-9" }] } as never)
      .mockResolvedValueOnce({
        rows: [
          {
            id: "order-9",
            order_number: "42",
            subtotal: "150000",
            discount: "0",
            tax: "13500",
            total: "163500",
          },
        ],
      } as never)
      .mockResolvedValueOnce({ rows: [] } as never);

    const { POST } = await import("./route");
    const res = await POST(
      request({
        lines: ONE_LINE,
        tenders: [{ method: "cash", amount: 1000 }],
        clientRequestId: "req-123",
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.invoice.orderId).toBe("order-9");
    expect(body.invoice.total).toBe("163500");
  });

  it("rejects positive line discount with 403 when caller lacks orders.discount", async () => {
    vi.mocked(auth.requirePermission).mockImplementation(async (perm) => {
      if (perm === PERMISSIONS.ordersDiscount) {
        return { session: null, error: NextResponse.json({ error: "forbidden" }, { status: 403 }) } as never;
      }
      return { session: { businessId: "biz-1", locationId: "loc-1", sub: "cashier-1" }, error: null } as never;
    });

    const { POST } = await import("./route");
    const res = await POST(
      request({
        lines: [{ ...ONE_LINE[0], discount: 10_000 }],
        tenders: [{ method: "cash" }],
      }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
    expect(invoiceService.createRetailInvoice).not.toHaveBeenCalled();
  });

  it("allows positive line discount when caller holds orders.discount", async () => {
    vi.mocked(auth.requirePermission).mockResolvedValue({
      session: { businessId: "biz-1", locationId: "loc-1", sub: "mgr-1" },
      error: null,
    } as never);
    vi.mocked(invoiceService.createRetailInvoice).mockResolvedValue({
      orderId: "order-disc",
      orderNumber: "43",
      subtotal: "100000",
      discount: "10000",
      tax: "0",
      total: "90000",
    } as never);

    const { POST } = await import("./route");
    const res = await POST(
      request({
        lines: [{ ...ONE_LINE[0], discount: 10_000 }],
        tenders: [{ method: "cash" }],
      }),
    );
    expect(res.status).toBe(200);
    expect(auth.requirePermission).toHaveBeenCalledWith(PERMISSIONS.ordersDiscount);
  });

  it("allows zero-discount invoice without orders.discount", async () => {
    vi.mocked(auth.requirePermission).mockImplementation(async (perm) => {
      if (perm === PERMISSIONS.ordersDiscount) {
        return { session: null, error: NextResponse.json({ error: "forbidden" }, { status: 403 }) } as never;
      }
      return { session: { businessId: "biz-1", locationId: "loc-1", sub: "cashier-1" }, error: null } as never;
    });
    vi.mocked(invoiceService.createRetailInvoice).mockResolvedValue({
      orderId: "order-zero",
      orderNumber: "44",
      subtotal: "100000",
      discount: "0",
      tax: "0",
      total: "100000",
    } as never);

    const { POST } = await import("./route");
    const res = await POST(
      request({
        lines: [{ ...ONE_LINE[0], discount: 0 }],
        tenders: [{ method: "cash" }],
      }),
    );
    expect(res.status).toBe(200);
    expect(auth.requirePermission).not.toHaveBeenCalledWith(PERMISSIONS.ordersDiscount);
  });
});
