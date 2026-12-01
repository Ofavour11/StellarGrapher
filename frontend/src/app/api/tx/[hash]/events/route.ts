import { NextResponse } from "next/server";
import { getTransaction, isNotFound } from "@/lib/horizon";
import { getTransactionEvents, isRpcUnreachableError } from "@/lib/soroban";
import { rateLimitRequest } from "@/lib/rate-limit";
import { isValidTxHash } from "@/lib/route-params";
import { apiError } from "@/lib/api-error";
import { apiRoute, methodNotAllowed } from "@/lib/api-route";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

interface Params { params: { hash: string } }

export const GET = apiRoute(async (req: Request, { params }: Params) => {
  const limited = rateLimitRequest(req, { scope: "tx-events" });
  if (limited) return limited;

  if (!isValidTxHash(params.hash)) {
    return apiError(400, "INVALID_PARAMETER", "Invalid transaction hash format");
  }
  const hash = params.hash.toLowerCase();

  let successful: boolean;
  try {
    ({ successful } = await getTransaction(hash));
  } catch (err) {
    if (isNotFound(err)) {
      return apiError(404, "TRANSACTION_NOT_FOUND", "Transaction not found");
    }
    logger.warn("[tx-events] transaction lookup failed", err);
    return apiError(502, "UPSTREAM_ERROR", "Horizon could not fetch the transaction");
  }
  // A failed transaction's events are discarded by the network.
  if (!successful) return NextResponse.json([]);

  let events: Awaited<ReturnType<typeof getTransactionEvents>>;
  try {
    events = await getTransactionEvents(hash);
  } catch (err) {
    logger.warn("[tx-events] event lookup failed", err);
    return isRpcUnreachableError(err)
      ? apiError(502, "RPC_UNREACHABLE", "RPC unreachable")
      : apiError(502, "UPSTREAM_ERROR", "Could not fetch the transaction's events");
  }
  if (!events) {
    return apiError(
      410,
      "EVENTS_UNAVAILABLE",
      "This transaction is outside the RPC retention window and has no indexed events"
    );
  }
  return NextResponse.json(events);
});

export const { POST, PUT, PATCH, DELETE } = {
  POST: methodNotAllowed("GET, OPTIONS"),
  PUT: methodNotAllowed("GET, OPTIONS"),
  PATCH: methodNotAllowed("GET, OPTIONS"),
  DELETE: methodNotAllowed("GET, OPTIONS"),
};
