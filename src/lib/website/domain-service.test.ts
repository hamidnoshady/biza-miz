import { beforeEach, describe, expect, it, vi } from "vitest";

const { cmsDomainQuote, cmsDomainSearch, orderCmsDomain, getWalletBalanceRial, recordWebsiteCharge } =
  vi.hoisted(() => ({
    cmsDomainQuote: vi.fn(),
    cmsDomainSearch: vi.fn(),
    orderCmsDomain: vi.fn(),
    getWalletBalanceRial: vi.fn(),
    recordWebsiteCharge: vi.fn(),
  }));

vi.mock("../cms/website-service", () => ({ cmsDomainQuote, cmsDomainSearch, orderCmsDomain }));
vi.mock("../wallet-service", () => ({ getWalletBalanceRial }));
vi.mock("./billing-service", () => ({
  recordWebsiteCharge,
  WalletInsufficientFundsError: class WalletInsufficientFundsError extends Error {},
}));
vi.mock("./setup-service", () => ({
  getWebsiteSetup: vi.fn().mockResolvedValue({ domain: "qa-example.ir" }),
  recordDomainOrder: vi.fn(),
}));

import { purchaseWebsiteDomain, searchWebsiteDomain } from "./domain-service";

const quote = (price: number, currency = "IRT") => ({
  availability: "available",
  availabilityMessage: "free",
  quote: { currency, operation: "register", period: 1, price, tld: "ir" },
  resellerEnabled: true,
});

const contact = {
  address: "Test Street",
  city: "Tehran",
  country: "IR",
  email: "qa@example.com",
  first_name: "QA",
  last_name: "Test",
  phone: "09170000000",
  postcode: "1234567890",
  state: "Tehran",
};

beforeEach(() => {
  vi.clearAllMocks();
  getWalletBalanceRial.mockResolvedValue(50_000_000);
});

describe("purchaseWebsiteDomain", () => {
  it("forwards the registrant contact and bills integer Rial once", async () => {
    cmsDomainQuote.mockResolvedValue({ ok: true, data: quote(202_800) });
    orderCmsDomain.mockResolvedValue({
      ok: true,
      data: { reference: "operation-1", state: "providerAccepted" },
    });

    const result = await purchaseWebsiteDomain(
      "business-1",
      { contact, domain: "qa-example.ir", operation: "register", period: 1 },
      { userId: "user-1" },
    );

    expect(result.ok).toBe(true);
    expect(orderCmsDomain).toHaveBeenCalledWith(
      "business-1",
      expect.objectContaining({ contact, domain: "qa-example.ir", operation: "register" }),
    );
    expect(recordWebsiteCharge).toHaveBeenCalledWith(
      expect.objectContaining({
        amountRial: 2_028_000,
        businessId: "business-1",
        kind: "domain_registration",
        reference: "operation-1",
      }),
    );
  });

  it("refuses an unsupported currency rather than guessing a Rial rate", async () => {
    cmsDomainQuote.mockResolvedValue({ ok: true, data: quote(10, "USD") });

    const result = await purchaseWebsiteDomain("business-1", {
      contact,
      domain: "qa-example.ir",
      operation: "register",
      period: 1,
    });

    expect(result).toEqual({ ok: false, error: "unsupported_currency" });
    expect(orderCmsDomain).not.toHaveBeenCalled();
  });
});

describe("searchWebsiteDomain", () => {
  it("converts every offered operation to Rial and includes the wallet balance", async () => {
    cmsDomainSearch.mockResolvedValue({
      ok: true,
      data: {
        availability: "registered",
        availabilityMessage: "taken",
        checkedWith: "rdap",
        domain: "qa-example.ir",
        ok: true,
        operations: ["transfer"],
        period: 1,
        quotes: { transfer: { currency: "IRT", price: 202_800 } },
        resellerEnabled: true,
        tld: "ir",
      },
    });

    const result = await searchWebsiteDomain("business-1", { domain: "qa-example.ir", period: 1 });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).toMatchObject({
      availability: "registered",
      balanceRial: 50_000_000,
      checkedWith: "rdap",
      quotesRial: { transfer: 2_028_000 },
    });
  });
});
