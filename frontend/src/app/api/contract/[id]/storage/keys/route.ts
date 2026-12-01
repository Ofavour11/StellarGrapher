import { NextResponse } from "next/server";
import { getIndexedStorageKeys, isIndexerConfigured, parseStorageKeyCursor } from "@/lib/indexed-db";
import { parsePageRequest } from "@/lib/history-cursor";
import { STORAGE_KEY_PAGE_SIZE } from "@/lib/contract-lists";
import { rateLimitRequest } from "@/lib/rate-limit";
import { isValidContractId } from "@/lib/route-params";
import { apiError } from "@/lib/api-error";
import { apiRoute, methodNotAllowed } from "@/lib/api-route";

export const dynamic = "force-dynamic";

interface Params { params: { id: string } }

export const GET = apiRoute(async (req: Request, { params }: Params) => {
  const limited = rateLimitRequest(req, { scope: "contract-storage-keys" });
  if (limited) return limited;

  if (!isValidContractId(params.id)) {
    return apiError(400, "INVALID_PARAMETER", "Invalid contract ID format");
  }

  if (!isIndexerConfigured()) {
    // This body is the endpoint's contract (#47), not the structured error shape.
    return NextResponse.json({ error: "indexer required" }, { status: 503 });
  }

  const request = parsePageRequest(new URL(req.url), STORAGE_KEY_PAGE_SIZE);
  if (!request || (request.before && !parseStorageKeyCursor(request.before.id))) {
    return apiError(400, "INVALID_CURSOR", "Invalid cursor");
  }

  const { items, nextCursor } = await getIndexedStorageKeys(params.id, request);
  return NextResponse.json({ keys: items, nextCursor });
});

export const { POST, PUT, PATCH, DELETE } = {
  POST: methodNotAllowed("GET, OPTIONS"),
  PUT: methodNotAllowed("GET, OPTIONS"),
  PATCH: methodNotAllowed("GET, OPTIONS"),
  DELETE: methodNotAllowed("GET, OPTIONS"),
};
