/**
 * Database disconnect resilience against a real PostgreSQL server.
 *
 * A database restart used to kill the Node process: pg emits `error` on a
 * checked-out Client with no listener, which becomes an uncaught exception and
 * the server's uncaughtException handler exits for anything it does not
 * recognise as a benign network error. This test terminates real backends and
 * proves the pool recovers and the guarded client emits an error instead of an
 * unhandled one.
 */
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { guardPgClient } from "../src/lib/pg-client-guard";

const rootDatabaseUrl = process.env.DATABASE_URL;
if (!rootDatabaseUrl) {
  throw new Error("DATABASE_URL is required for database integration tests");
}

let admin: Client;
let dbLib: typeof import("../src/lib/db");

function adminUrl(): string {
  const url = new URL(rootDatabaseUrl!);
  url.pathname = "/postgres";
  return url.toString();
}

async function terminateBackend(pid: number): Promise<void> {
  await admin.query("SELECT pg_terminate_backend($1)", [pid]);
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

beforeAll(async () => {
  admin = new Client({ connectionString: adminUrl() });
  await admin.connect();
  process.env.DATABASE_URL = rootDatabaseUrl;
  dbLib = await import("../src/lib/db");
});

afterAll(async () => {
  await dbLib?.closeDatabasePool().catch(() => {});
  await admin?.end().catch(() => {});
});

describe("PostgreSQL disconnect survival", () => {
  it("recovers after an idle pooled connection is terminated", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const first = await dbLib.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      const pid = first.rows[0].pid;
      await terminateBackend(pid);
      await wait(150);
      const recovered = await dbLib.query<{ ok: number }>("SELECT 1 AS ok");
      expect(recovered.rows[0].ok).toBe(1);
    } finally {
      logged.mockRestore();
    }
  });

  it("does not turn a mid-query backend termination into an unhandled client error", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const client = await dbLib.getPool().connect();
      const { rows } = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      const pid = rows[0].pid;
      // pg-pool removes its idle listener while checked out; the permanent
      // guard must still be there so EventEmitter does not throw.
      expect(client.listenerCount("error")).toBeGreaterThanOrEqual(1);
      const errorSeen = new Promise<Error>((resolve) => client.once("error", resolve));
      await terminateBackend(pid);
      const socketError = await errorSeen;
      expect(socketError.message).toMatch(/terminat|connection/i);
      await expect(client.query("SELECT 1")).rejects.toBeDefined();
      client.release(socketError);
      await wait(50);
      const recovered = await dbLib.query<{ ok: number }>("SELECT 1 AS ok");
      expect(recovered.rows[0].ok).toBe(1);
    } finally {
      logged.mockRestore();
    }
  });

  it("guards a raw pg Client through a backend termination", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const client = guardPgClient(new Client({ connectionString: rootDatabaseUrl }), "test raw client");
    try {
      await client.connect();
      const { rows } = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      const errorSeen = new Promise<Error>((resolve) => client.once("error", resolve));
      await terminateBackend(rows[0].pid);
      const error = await errorSeen;
      expect(error).toBeInstanceOf(Error);
      expect(logged).toHaveBeenCalledWith("test raw client error:", error.message);
      await client.end().catch(() => {});
    } finally {
      logged.mockRestore();
    }
  });
});
