import { NextResponse } from "next/server";
import { getContractInfo, getContractWasmInfo, isRpcUnreachableError } from "@/lib/soroban";
import { getIndexedGaps } from "@/lib/indexed-db";
import { rateLimitRequest } from "@/lib/rate-limit";
import { isValidContractId } from "@/lib/route-params";
import { apiError } from "@/lib/api-error";
import { apiRoute, methodNotAllowed } from "@/lib/api-route";
import { cacheHeaders, ledgerEtag, notModified } from "@/lib/http-cache";

export const dynamic = "force-dynamic";

interface Params { params: { id: string } }

function resolveAllowedOrigin(req: Request): string | null {
  const configured = process.env.CORS_ALLOWED_ORIGINS;
  const origin = req.headers.get("origin");

  // Default to "*" in dev; in prod require an explicit allowlist.
  const allowList = (configured ?? (process.env.NODE_ENV === "production" ? "" : "*"))
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);

  if (allowList.includes("*")) return "*";
  if (origin && allowList.includes(origin)) return origin;
  return null;
}

function withCors<R extends Response>(req: Request, res: R): R {
  const allowedOrigin = resolveAllowedOrigin(req);
  if (allowedOrigin) {
    res.headers.set("Access-Control-Allow-Origin", allowedOrigin);
  }
  // Shared caches must keep a copy per origin unless every origin gets the same headers.
  if (allowedOrigin !== "*") res.headers.append("Vary", "Origin");
  // Credentials are not allowed by default.
  res.headers.set("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Request-ID");
  res.headers.set("Access-Control-Expose-Headers", "X-Request-ID");
  res.headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization, If-None-Match, X-Request-ID");
  res.headers.set("Access-Control-Expose-Headers", "ETag, X-Request-ID");
  return res;
}

export async function OPTIONS(req: Request) {
  return withCors(req, new NextResponse(null, { status: 204 }));
}

interface ResourceLimits {
  cpuInsns: number | null;
  memBytes: number | null;
  ledgerReadBytes: number | null;
  ledgerWriteBytes: number | null;
  ledgerReadEntries: number | null;
  ledgerWriteEntries: number | null;
}

function toNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function extractResourceLimits(entry: unknown): ResourceLimits | null {
  if (!entry || typeof entry !== "object") return null;
  const record = entry as Record<string, unknown>;
  const contractData = record.contractData as Record<string, unknown> | undefined;
  const val = (contractData?.val ?? record.val) as Record<string, unknown> | undefined;
  const executable = val?.executable as Record<string, unknown> | undefined;
  const wasm = executable?.wasm as Record<string, unknown> | undefined;
  const limits = (wasm?.limits ?? val?.limits ?? record.limits) as Record<string, unknown> | undefined;
  if (!limits) return null;
  return {
    cpuInsns: toNumber(limits.cpuInsns ?? limits.cpu_insns),
    memBytes: toNumber(limits.memBytes ?? limits.mem_bytes),
    ledgerReadBytes: toNumber(limits.ledgerReadBytes ?? limits.ledger_read_bytes),
    ledgerWriteBytes: toNumber(limits.ledgerWriteBytes ?? limits.ledger_write_bytes),
    ledgerReadEntries: toNumber(limits.ledgerReadEntries ?? limits.ledger_read_entries),
    ledgerWriteEntries: toNumber(limits.ledgerWriteEntries ?? limits.ledger_write_entries),
  };
}

function extractWasmSize(entry: unknown): number | null {
  if (!entry || typeof entry !== "object") return null;
  const record = entry as Record<string, unknown>;
  const contractData = record.contractData as Record<string, unknown> | undefined;
  const val = (contractData?.val ?? record.val) as Record<string, unknown> | undefined;
  const executable = val?.executable as Record<string, unknown> | undefined;
  const wasm = executable?.wasm as Record<string, unknown> | undefined;
  const code = wasm?.code as unknown;
  if (typeof code === "string") {
    // Soroban returns the WASM code as a base64-encoded string.
    try {
      return Buffer.from(code, "base64").byteLength;
    } catch {
      return null;
    }
  }
  if (Array.isArray(code)) return code.length;
  return toNumber(wasm?.size ?? wasm?.byteLength);
}

function extractExpirationLedger(entry: unknown): number | null {
  if (!entry || typeof entry !== "object") return null;
  const record = entry as Record<string, unknown>;
  const contractData = record.contractData as Record<string, unknown> | undefined;
  const val = (contractData?.val ?? record.val) as Record<string, unknown> | undefined;
  const executable = val?.executable as Record<string, unknown> | undefined;
  const wasm = executable?.wasm as Record<string, unknown> | undefined;
  return toNumber(
    record.liveUntilLedgerSeq ??
      record.liveUntilLedger ??
      record.expirationLedger ??
      record.expirationLedgerSeq ??
      contractData?.liveUntilLedgerSeq ??
      val?.liveUntilLedgerSeq ??
      wasm?.liveUntilLedgerSeq,
  );
}

/** Pointers that help a self-hoster work out why a lookup failed. */
function errorDetails() {
  return {
    rpcUrl: process.env.NEXT_PUBLIC_SOROBAN_RPC_URL ?? null,
    docsUrl: "https://github.com/prism-explorer/prism#self-hosting",
  };
}

export const GET = apiRoute(async (req: Request, { params }: Params) => {
  const limited = rateLimitRequest(req, { scope: "contract-info" });
  if (limited) return withCors(req, limited);

  if (!isValidContractId(params.id)) {
    return withCors(req, NextResponse.json({ error: "Invalid contract ID format" }, { status: 400 }));
  }

  let info: Awaited<ReturnType<typeof getContractInfo>>;
  let historyGaps: Awaited<ReturnType<typeof getIndexedGaps>>;
  try {
    [info, historyGaps] = await Promise.all([getContractInfo(params.id), getIndexedGaps()]);
  } catch (err) {
    if (isRpcUnreachableError(err)) {
      return withCors(
        req,
        apiError(502, "RPC_UNREACHABLE", "RPC unreachable", { details: errorDetails() })
      );
    }
    throw err;
  }

  if (!info) {
    return withCors(
      req,
      apiError(404, "CONTRACT_NOT_FOUND", "Contract not found or unreachable", { details: errorDetails() })
    );
  }
  // TTL moves with every ledger and the indexer adds gaps and deployment info
  // independently of the instance entry, so each is part of the version.
  const seq = info.lastModifiedLedgerSeq;
  const etag =
    seq === undefined
      ? null
      : ledgerEtag(
          "contract",
          seq,
          info.liveUntilLedgerSeq,
          info.ttl,
          info.deploymentLedger,
          historyGaps.at(-1)?.toLedger
        );
  const unchanged = etag && notModified(req, etag);
  if (unchanged) return withCors(req, unchanged);

  const wasm = info.executable === "wasm" ? await getContractWasmInfo(params.id) : null;

  // Use the fetched WASM for its size and parse any resource metadata exposed by RPC.
  const ledgerEntries = "ledgerEntries" in info ? info.ledgerEntries : undefined;
  const entries = Array.isArray(ledgerEntries) ? ledgerEntries : [];
  let wasmSize: number | null = wasm?.size ?? null;
  let resourceLimits: ResourceLimits | null = null;
  let expirationLedger: number | null = info.liveUntilLedgerSeq ?? null;
  for (const entry of entries) {
    if (wasmSize === null) wasmSize = extractWasmSize(entry);
    if (resourceLimits === null) resourceLimits = extractResourceLimits(entry);
    if (expirationLedger === null) expirationLedger = extractExpirationLedger(entry);
    if (wasmSize !== null && resourceLimits !== null && expirationLedger !== null) break;
  }

  // Gaps are ledger ranges the indexer skipped for every contract; the UI can flag them.
  return withCors(
    req,
    NextResponse.json(
      { ...info, historyGaps, wasmSize, resourceLimits, expirationLedger },
      { headers: etag ? cacheHeaders(etag) : undefined }
    )
  );
}, withCors);

export const { POST, PUT, PATCH, DELETE } = {
  POST: methodNotAllowed("GET, OPTIONS"),
  PUT: methodNotAllowed("GET, OPTIONS"),
  PATCH: methodNotAllowed("GET, OPTIONS"),
  DELETE: methodNotAllowed("GET, OPTIONS"),
};
