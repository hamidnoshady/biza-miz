import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { guardPgClient } from "./pg-client-guard";

class FakeClient extends EventEmitter {}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("guardPgClient", () => {
  it("turns a socket error into a log instead of an unhandled 'error' event", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const client = guardPgClient(new FakeClient(), "test client");
    expect(() => client.emit("error", new Error("Connection terminated unexpectedly"))).not.toThrow();
    expect(logged).toHaveBeenCalledWith("test client error:", "Connection terminated unexpectedly");
  });

  it("leaves plain test doubles alone when they have no event emitter", () => {
    const client = { query: vi.fn() };
    expect(guardPgClient(client)).toBe(client);
  });

  it("is idempotent and returns the same client", () => {
    const client = new FakeClient();
    const first = guardPgClient(client);
    const second = guardPgClient(first, "other label");
    expect(second).toBe(client);
    expect(client.listenerCount("error")).toBe(1);
  });
});
