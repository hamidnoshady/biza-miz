/**
 * Keep a PostgreSQL socket error from becoming a process-killing
 * `uncaughtException`.
 *
 * `pg` emits `error` on a `Client` whenever the socket dies, including on a
 * client checked out of a pool (pg-pool removes its idle-client listener while
 * the client is checked out). An EventEmitter `error` with no listener throws
 * synchronously and reaches `process.on("uncaughtException")`, which is how a
 * database restart turned into a production app restart. A listener turns that
 * into a logged transport failure; the caller's pending query still rejects and
 * the pool discards the dead client on release.
 */
const guarded = new WeakSet<object>();

export function guardPgClient<T extends object>(client: T, label = "postgres client"): T {
  const target = client as unknown as object;
  if (guarded.has(target)) return client;
  guarded.add(target);
  const on = (client as { on?: unknown }).on;
  if (typeof on === "function") {
    on.call(client, "error", (error: unknown) => {
      console.error(`${label} error:`, error instanceof Error ? error.message : String(error));
    });
  }
  return client;
}
