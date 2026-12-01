import { NextResponse } from "next/server";
import { getLedgerThroughput, type LedgerThroughput } from "@/lib/horizon";
import { countIndexedActiveContracts } from "@/lib/indexed-db";
import { rateLimitRequest } from "@/lib/rate-limit";
import { apiError } from "@/lib/api-error";
import { apiRoute, methodNotAllowed } from "@/lib/api-route";

export const dynamic = "force-dynamic";

/** About 24 hours of ledgers at 5 s each: the window a contract counts as active in. */
const ACTIVE_WINDOW_LEDGERS = 17_280;

export const GET = apiRoute(async (req: Request) => {
  const limited = rateLimitRequest(req, { scope: "network-stats" });
  if (limited) return limited;

  let throughput: LedgerThroughput;
  try {
    throughput = await getLedgerThroughput();
  } catch (err) {
    console.warn("[api] could not fetch recent ledgers", err);
    return apiError(502, "UPSTREAM_ERROR", "Could not fetch recent ledgers");
  }

  const { tps, avgLedgerCloseMs, latestLedger } = throughput;
  const activeContracts = await countIndexedActiveContracts(latestLedger - ACTIVE_WINDOW_LEDGERS);
  return NextResponse.json({ tps, avgLedgerCloseMs, activeContracts, latestLedger });
});

export const { POST, PUT, PATCH, DELETE } = {
  POST: methodNotAllowed("GET, OPTIONS"),
  PUT: methodNotAllowed("GET, OPTIONS"),
  PATCH: methodNotAllowed("GET, OPTIONS"),
  DELETE: methodNotAllowed("GET, OPTIONS"),
};
