import { checkRpcHealth } from "./soroban";
import { checkHorizonHealth } from "./horizon";
import { isIndexerConfigured, pingDatabase } from "./indexed-db";

export type ComponentStatus = "ok" | "down" | "not_configured";

export interface HealthReport {
  status: "ok" | "degraded";
  components: { rpc: ComponentStatus; horizon: ComponentStatus; db: ComponentStatus };
}

const CHECK_TIMEOUT_MS = 3_000;
/** The endpoint isn't rate-limited, so reuse a report to spare the upstreams. */
const REPORT_TTL_MS = 5_000;

async function probe(name: string, check: () => Promise<void>): Promise<ComponentStatus> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timed out")), CHECK_TIMEOUT_MS);
    });
    await Promise.race([check(), timeout]);
    return "ok";
  } catch (err) {
    // The reason stays in the log: it can name internal hosts.
    console.warn(`[health] ${name} check failed`, err);
    return "down";
  } finally {
    clearTimeout(timer);
  }
}

async function runChecks(): Promise<HealthReport> {
  const [rpc, horizon, db] = await Promise.all([
    probe("rpc", checkRpcHealth),
    probe("horizon", checkHorizonHealth),
    // The indexer is optional, so running without one is not a fault.
    isIndexerConfigured() ? probe("db", pingDatabase) : Promise.resolve("not_configured" as const),
  ]);
  const degraded = [rpc, horizon, db].includes("down");
  return { status: degraded ? "degraded" : "ok", components: { rpc, horizon, db } };
}

let latest: { report: Promise<HealthReport>; expiresAt: number } | undefined;

export function getHealthReport(): Promise<HealthReport> {
  if (!latest || Date.now() >= latest.expiresAt) {
    latest = { report: runChecks(), expiresAt: Date.now() + REPORT_TTL_MS };
  }
  return latest.report;
}

/** Exported for testing only — forgets the cached report. */
export function _clearHealthCacheForTesting(): void {
  latest = undefined;
}
