import { describe, expect, it } from "vitest";
import {
  DEMO_SESSION_LIMIT_DEFAULT,
  DEMO_SESSION_LIMIT_MAX,
  DEMO_TERMINATE_REASON_MAX,
  escapeDemoLike,
  parseDemoSessionListParams,
  parseDemoTerminateInput,
} from "./demo-admin";

const ID = "11111111-1111-4111-8111-111111111111";

describe("parseDemoSessionListParams", () => {
  it("defaults to the first page of 25 with no filters", () => {
    const parsed = parseDemoSessionListParams(new URLSearchParams());
    expect(parsed).toEqual({
      ok: true,
      value: {
        status: null,
        industry: null,
        query: "",
        limit: DEMO_SESSION_LIMIT_DEFAULT,
        offset: 0,
      },
    });
  });

  it("parses a status, industry, trimmed query, limit and offset", () => {
    const parsed = parseDemoSessionListParams(
      new URLSearchParams(
        `status=provisioning&industry=jewelry&q=%20demo-x%20&limit=${DEMO_SESSION_LIMIT_MAX}&offset=50`,
      ),
    );
    expect(parsed).toEqual({
      ok: true,
      value: {
        status: "provisioning",
        industry: "jewelry",
        query: "demo-x",
        limit: DEMO_SESSION_LIMIT_MAX,
        offset: 50,
      },
    });
  });

  it("rejects unknown statuses, industries and out-of-range paging", () => {
    for (const query of [
      "status=deleted",
      "industry=not_a_trade",
      "limit=0",
      "limit=101",
      "limit=abc",
      "offset=-1",
      "offset=1000001",
      `q=${"a".repeat(101)}`,
    ]) {
      const parsed = parseDemoSessionListParams(new URLSearchParams(query));
      expect(parsed.ok, query).toBe(false);
    }
  });
});

describe("escapeDemoLike", () => {
  it("escapes LIKE wildcards and the escape character itself", () => {
    expect(escapeDemoLike("demo_%\\x")).toBe("demo\\_\\%\\\\x");
  });
});

describe("parseDemoTerminateInput", () => {
  it("accepts terminate with a normalized UUID and optional reason", () => {
    expect(parseDemoTerminateInput({ action: "terminate", id: ID.toUpperCase() })).toEqual({
      ok: true,
      value: { id: ID, reason: null },
    });
    expect(
      parseDemoTerminateInput({ action: "terminate", id: ` ${ID} `, reason: "  cleanup  " }),
    ).toEqual({
      ok: true,
      value: { id: ID, reason: "cleanup" },
    });
    expect(
      parseDemoTerminateInput({ action: "terminate", id: ID, reason: "   " }),
    ).toEqual({ ok: true, value: { id: ID, reason: null } });
  });

  it("rejects malformed bodies, actions, ids and over-long reasons", () => {
    for (const body of [
      null,
      [],
      "terminate",
      {},
      { action: "delete", id: ID },
      { action: "terminate", id: "not-a-uuid" },
      { action: "terminate", id: ID, reason: 42 },
      { action: "terminate", id: ID, reason: "x".repeat(DEMO_TERMINATE_REASON_MAX + 1) },
    ]) {
      expect(parseDemoTerminateInput(body).ok, JSON.stringify(body)).toBe(false);
    }
  });
});
