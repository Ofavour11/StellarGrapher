import { NextResponse } from "next/server";
import { getIndexedAccountContracts, isIndexerConfigured } from "@/lib/indexed-db";
import { getAccount, isNotFound } from "@/lib/horizon";
import { isValidAccountId } from "@/lib/route-params";
import { parsePageRequest } from "@/lib/history-cursor";
import { ACCOUNT_CONTRACT_PAGE_SIZE } from "@/lib/contract-lists";
import { rateLimitRequest } from "@/lib/rate-limit";
import { apiError } from "@/lib/api-error";
import { apiRoute, methodNotAllowed } from "@/lib/api-route";

export const dynamic = "force-dynamic";

interface Params { params: { id: string } }

export const GET = apiRoute(async (req: Request, { params }: Params) => {
  const limited = rateLimitRequest(req, { scope: "account-contracts" });
  if (limited) return limited;

  if (!isValidAccountId(params.id)) {
    return apiError(400, "INVALID_PARAMETER", "Invalid account ID format");
  }

  const request = parsePageRequest(new URL(req.url), ACCOUNT_CONTRACT_PAGE_SIZE);
  if (!request) return apiError(400, "INVALID_CURSOR", "Invalid cursor");

  if (!isIndexerConfigured()) {
    return apiError(503, "INDEXER_NOT_CONFIGURED", "Listing deployed contracts requires the indexer");
  }

  try {
    await getAccount(params.id);
  } catch (err) {
    if (isNotFound(err)) return apiError(404, "ACCOUNT_NOT_FOUND", "Account not found");
    console.warn("[api] could not look up account", err);
    return apiError(502, "UPSTREAM_ERROR", "Could not look up the account");
  }

  const { items, nextCursor } = await getIndexedAccountContracts(params.id, request);
  const contracts = items.map((c) => ({
    contractId: c.contractId,
    deployedAtLedger: c.deploymentLedger,
    deployedAt: c.createdAt,
  }));
  return NextResponse.json({ contracts, nextCursor });
});

export const { POST, PUT, PATCH, DELETE } = {
  POST: methodNotAllowed("GET, OPTIONS"),
  PUT: methodNotAllowed("GET, OPTIONS"),
  PATCH: methodNotAllowed("GET, OPTIONS"),
  DELETE: methodNotAllowed("GET, OPTIONS"),
};
