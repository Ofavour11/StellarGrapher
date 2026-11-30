import { NextResponse } from "next/server";
import { getContractInfo, getContractWasmInfo, getWasmUploadLedger } from "@/lib/soroban";
import { matchesEtag, wasmEtag } from "@/lib/http-cache";
import { rateLimitRequest } from "@/lib/rate-limit";
import { isValidContractId } from "@/lib/route-params";
import { apiError } from "@/lib/api-error";
import { apiRoute, methodNotAllowed } from "@/lib/api-route";

export const dynamic = "force-dynamic";

const CACHE_CONTROL = "public, max-age=3600, immutable";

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

  const uploadLedger = info.wasmHash ? await getWasmUploadLedger(info.wasmHash) : null;
  const etag = uploadLedger === null ? null : wasmEtag(uploadLedger, info.wasmHash!);
  const headers: Record<string, string> = {
    "Cache-Control": CACHE_CONTROL,
    ...(etag ? { ETag: etag } : {}),
  };
  if (etag && matchesEtag(req.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers: { ...headers, Vary: "Accept-Encoding" } });
  }

  const wasm = await getContractWasmInfo(params.id);
  if (!wasm) {
    return apiError(502, "UPSTREAM_ERROR", "Could not fetch WASM bytecode");
  }
  return NextResponse.json(wasm, { headers });
});

export const { POST, PUT, PATCH, DELETE } = {
  POST: methodNotAllowed("GET, OPTIONS"),
  PUT: methodNotAllowed("GET, OPTIONS"),
  PATCH: methodNotAllowed("GET, OPTIONS"),
  DELETE: methodNotAllowed("GET, OPTIONS"),
};
