import { NextResponse } from "next/server";
import { getContractInfo, getContractWasmInfo, getWasmUploadLedger } from "@/lib/soroban";
import { getContractInfo, getContractWasm, getContractWasmInfo, getWasmUploadLedger, isRpcUnreachableError } from "@/lib/soroban";
import { matchesEtag, wasmEtag } from "@/lib/http-cache";
import { rateLimitRequest } from "@/lib/rate-limit";
import { isValidContractId } from "@/lib/route-params";
import { apiError } from "@/lib/api-error";
import { apiRoute, methodNotAllowed } from "@/lib/api-route";
import { cacheHeaders, ledgerEtag, notModified } from "@/lib/http-cache";

export const dynamic = "force-dynamic";

const CACHE_CONTROL = "public, max-age=3600, immutable";

interface Params { params: { id: string } }

/**
 * Download a contract's raw WASM bytecode. `?format=json` returns its size and
 * parsed spec instead.
 */
export const GET = apiRoute(async (req: Request, { params }: Params) => {
  const limited = rateLimitRequest(req, { scope: "contract-wasm" });
  if (limited) return limited;

  if (!isValidContractId(params.id)) {
    return apiError(400, "INVALID_PARAMETER", "Invalid contract ID format");
  }

  let info: Awaited<ReturnType<typeof getContractInfo>>;
  try {
    info = await getContractInfo(params.id);
  } catch (err) {
    if (isRpcUnreachableError(err)) {
      return apiError(502, "RPC_UNREACHABLE", "RPC unreachable");
    }
    throw err;
  }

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
  if (new URL(req.url).searchParams.get("format") === "json") {
    const parsed = await getContractWasmInfo(params.id);
    if (!parsed) return apiError(502, "UPSTREAM_ERROR", "Could not fetch WASM bytecode");
    return NextResponse.json(parsed, { headers });
  }

  let rawWasm: Buffer;
  try {
    rawWasm = await getContractWasm(params.id);
  } catch (err) {
    console.warn("[api] could not fetch WASM bytecode", err);
    return apiError(502, "UPSTREAM_ERROR", "Could not fetch WASM bytecode");
  }

  return new NextResponse(new Uint8Array(rawWasm), {
    headers: {
      "Content-Type": "application/wasm",
      "Content-Disposition": `attachment; filename="${params.id}.wasm"`,
      ...headers,
    },
  });
});

export const { POST, PUT, PATCH, DELETE } = {
  POST: methodNotAllowed("GET, OPTIONS"),
  PUT: methodNotAllowed("GET, OPTIONS"),
  PATCH: methodNotAllowed("GET, OPTIONS"),
  DELETE: methodNotAllowed("GET, OPTIONS"),
};
