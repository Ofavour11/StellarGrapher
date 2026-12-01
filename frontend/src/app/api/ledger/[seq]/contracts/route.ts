import { NextResponse } from "next/server";
import { getIndexedLedgerContracts, isIndexerConfigured } from "@/lib/indexed-db";
import { parsePageRequest } from "@/lib/history-cursor";
import { LEDGER_CONTRACT_PAGE_SIZE } from "@/lib/contract-lists";
import { rateLimitRequest } from "@/lib/rate-limit";
import { apiError } from "@/lib/api-error";
import { apiRoute, methodNotAllowed } from "@/lib/api-route";

export const dynamic = "force-dynamic";

interface Params { params: { seq: string } }

export const GET = apiRoute(async (req: Request, { params }: Params) => {
  const limited = rateLimitRequest(req, { scope: "ledger-contracts" });
  if (limited) return limited;

  const seq = Number(params.seq);
  if (!/^\d+$/.test(params.seq) || seq > 4_294_967_295) {
    return apiError(400, "INVALID_LEDGER_SEQUENCE", "Invalid ledger sequence");
  }

  const request = parsePageRequest(new URL(req.url), LEDGER_CONTRACT_PAGE_SIZE);
  if (!request) return apiError(400, "INVALID_CURSOR", "Invalid cursor");

  if (!isIndexerConfigured()) {
    return apiError(
      503,
      "INDEXER_NOT_CONFIGURED",
      "No indexer configured for this deployment — contracts can't be listed by ledger."
    );
  }

  const { items, nextCursor } = await getIndexedLedgerContracts(seq, request);
  return NextResponse.json({ contracts: items, nextCursor });
});

export const { POST, PUT, PATCH, DELETE } = {
  POST: methodNotAllowed("GET, OPTIONS"),
  PUT: methodNotAllowed("GET, OPTIONS"),
  PATCH: methodNotAllowed("GET, OPTIONS"),
  DELETE: methodNotAllowed("GET, OPTIONS"),
};
