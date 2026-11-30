import { NextResponse } from "next/server";
import { getContractInfo, getContractWasmInfo } from "@/lib/soroban";
import { rateLimitRequest } from "@/lib/rate-limit";
import { isValidContractId } from "@/lib/route-params";
import { apiError } from "@/lib/api-error";
import { apiRoute, methodNotAllowed } from "@/lib/api-route";
import { cacheHeaders, ledgerEtag, notModified } from "@/lib/http-cache";

export const dynamic = "force-dynamic";

interface Params { params: { id: string } }

export const GET = apiRoute(async (req: Request, { params }: Params) => {
  const limited = rateLimitRequest(req, { scope: "contract-wasm" });
  if (limited) return limited;

  if (!isValidContractId(params.id)) {
    return NextResponse.json({ error: "Invalid contract ID format" }, { status: 400 });
  }

  const info = await getContractInfo(params.id);
  if (!info) {
    return apiError(404, "CONTRACT_NOT_FOUND", "Contract not found or unreachable");
  }
  if (info.executable !== "wasm") {
    return apiError(400, "NOT_A_WASM_CONTRACT", "This contract has no WASM — it's a Stellar Asset Contract");
  }
  // An upgrade rewrites the instance entry, so its ledger versions the WASM.
  const seq = info.lastModifiedLedgerSeq;
  const etag = seq === undefined ? null : ledgerEtag("wasm", seq);
  const unchanged = etag && notModified(req, etag);
  if (unchanged) return unchanged;

  const wasm = await getContractWasmInfo(params.id);
  if (!wasm) {
    return apiError(502, "UPSTREAM_ERROR", "Could not fetch WASM bytecode");
  }
  return NextResponse.json(wasm, { headers: etag ? cacheHeaders(etag) : undefined });
});

export const { POST, PUT, PATCH, DELETE } = {
  POST: methodNotAllowed("GET, OPTIONS"),
  PUT: methodNotAllowed("GET, OPTIONS"),
  PATCH: methodNotAllowed("GET, OPTIONS"),
  DELETE: methodNotAllowed("GET, OPTIONS"),
};
