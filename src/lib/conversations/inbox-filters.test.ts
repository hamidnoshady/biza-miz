import { describe, expect, it } from "vitest";
import {
  INBOX_PAGE_SIZE,
  inboxFilterQuery,
  inboxOffset,
  isInboxStatusFilter,
  parseInboxFilters,
} from "./inbox-filters";

const BUSINESS = "11111111-1111-4111-8111-111111111111";
const MEMBER = "22222222-2222-4222-8222-222222222222";
const LOCATION = "33333333-3333-4333-8333-333333333333";

function params(query: string): URLSearchParams {
  return new URLSearchParams(query);
}

describe("parseInboxFilters", () => {
  it("defaults to the whole live inbox", () => {
    const parsed = parseInboxFilters(params(""));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.filters).toEqual({
      status: "all",
      channel: null,
      memberId: null,
      locationId: null,
      q: "",
      syncFailure: false,
      from: null,
      to: null,
      page: 1,
    });
  });

  it("accepts every declared status filter", () => {
    for (const status of ["all", "unread", "attention", "assigned", "resolved"] as const) {
      const parsed = parseInboxFilters(params(`status=${status}`));
      expect(parsed.ok, status).toBe(true);
      if (parsed.ok) expect(parsed.filters.status).toBe(status);
    }
    expect(isInboxStatusFilter("unred")).toBe(false);
  });

  it("rejects a status, channel, member or date it does not understand", () => {
    const cases: Array<[string, string]> = [
      ["status=unred", "status"],
      ["channel=twitter", "channel"],
      ["member=not-a-uuid", "member"],
      ["location=not-a-uuid", "location"],
      ["from=2026-13-01", "from"],
      ["to=yesterday", "to"],
      ["from=2026-11-30&to=2026-11-01", "range"],
    ];
    for (const [query, error] of cases) {
      const parsed = parseInboxFilters(params(query));
      expect(parsed.ok, query).toBe(false);
      if (!parsed.ok) expect(parsed.error).toBe(error);
    }
  });

  it("clamps a malformed page instead of failing the whole view", () => {
    for (const page of ["0", "-3", "abc", "999999"]) {
      const parsed = parseInboxFilters(params(`page=${page}`));
      expect(parsed.ok).toBe(true);
      if (parsed.ok) expect(parsed.filters.page).toBe(1);
    }
    const parsed = parseInboxFilters(params("page=3"));
    if (parsed.ok) expect(parsed.filters.page).toBe(3);
  });

  it("treats only sync=failed as a failure filter", () => {
    const yes = parseInboxFilters(params("sync=failed"));
    expect(yes.ok && yes.filters.syncFailure).toBe(true);
    const no = parseInboxFilters(params("sync=anything"));
    expect(no.ok && no.filters.syncFailure).toBe(false);
  });
});

describe("inboxFilterQuery", () => {
  const base = parseInboxFilters(params(""));
  if (!base.ok) throw new Error("default filters must parse");

  it("always scopes to the tenant", () => {
    const query = inboxFilterQuery(BUSINESS, base.filters);
    expect(query.clauses[0]).toBe("c.business_id = $1");
    expect(query.params[0]).toBe(BUSINESS);
  });

  it("translates each status into a clause that matches its label", () => {
    const clausesFor = (status: string) => {
      const parsed = parseInboxFilters(params(`status=${status}`));
      if (!parsed.ok) throw new Error(status);
      return inboxFilterQuery(BUSINESS, parsed.filters).clauses.join(" AND ");
    };
    expect(clausesFor("all")).not.toContain("status");
    expect(clausesFor("unread")).toContain("c.unread_count > 0");
    expect(clausesFor("attention")).toContain("c.needs_attention");
    expect(clausesFor("assigned")).toContain("c.assigned_membership_id IS NOT NULL");
    expect(clausesFor("resolved")).toContain("c.status = 'resolved'");
  });

  it("numbers positional parameters contiguously", () => {
    const parsed = parseInboxFilters(
      params(`channel=woocommerce&member=${MEMBER}&location=${LOCATION}&from=2026-11-01&to=2026-11-30&q=ali`),
    );
    if (!parsed.ok) throw new Error(parsed.error);
    const query = inboxFilterQuery(BUSINESS, parsed.filters);
    // One clause deliberately reuses its parameter (the search matches three
    // columns with one `$n`), so the set of distinct positions is what must
    // cover every parameter exactly once.
    const numbers = query.clauses
      .flatMap((clause) => [...clause.matchAll(/\$(\d+)/g)].map((match) => Number(match[1])));
    const distinct = [...new Set(numbers)].sort((a, b) => a - b);
    expect(distinct).toEqual(Array.from({ length: query.params.length }, (_, index) => index + 1));
  });

  it("makes the end date inclusive by asking for the day after", () => {
    const parsed = parseInboxFilters(params("to=2026-11-30"));
    if (!parsed.ok) throw new Error(parsed.error);
    const query = inboxFilterQuery(BUSINESS, parsed.filters);
    expect(query.clauses.some((clause) => clause.includes("interval '1 day'"))).toBe(true);
  });

  it("escapes LIKE wildcards typed by a person", () => {
    const parsed = parseInboxFilters(params("q=100%_off"));
    if (!parsed.ok) throw new Error(parsed.error);
    const query = inboxFilterQuery(BUSINESS, parsed.filters);
    const term = query.params.find((value) => typeof value === "string" && value.startsWith("%"));
    expect(term).toBe("%100\\%\\_off%");
  });

  it("pages by a fixed size", () => {
    const parsed = parseInboxFilters(params("page=3"));
    if (!parsed.ok) throw new Error(parsed.error);
    expect(inboxOffset(parsed.filters)).toBe(INBOX_PAGE_SIZE * 2);
  });
});
