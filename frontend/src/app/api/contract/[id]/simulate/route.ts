import { NextResponse } from "next/server";
import { getContractWasmInfo, simulateInvocation } from "@/lib/soroban";
import { coerceArgInput } from "@/lib/xdr";
import { rateLimitRequest } from "@/lib/rate-limit";
import { isValidContractId } from "@/lib/route-params";
import type { ContractTypeDef } from "@/types";
import { apiError } from "@/lib/api-error";
import { apiRoute, methodNotAllowed } from "@/lib/api-route";

export const dynamic = "force-dynamic";

/** Simulation costs the RPC far more than a read, so it gets a tighter limit of its own. */
const MAX_SIMULATIONS_PER_MINUTE = 5;

/** Keep simulation payloads bounded while allowing larger structured arguments. */
const MAX_BODY_BYTES = 1024 * 1024;

interface Params { params: { id: string } }

interface SimulateBody {
  functionName?: string;
  args?: { value: string; type: string }[];
  /**
   * Optional contract type definitions (structs, unions, enums) used to
   * coerce structured arguments correctly — the same path the UI takes via
   * the server action. When omitted, Prism fetches the types from the WASM
   * (using the cached result when available) so API callers get the same
   * coercion quality as the UI without having to supply the types themselves.
   */
  types?: ContractTypeDef[];
}

/**
 * Gas estimation surfaced to the invocation tool after a dry-run simulation.
 * Values are sourced from the `simulateTransaction` response so the UI can
 * show a fee breakdown before the user submits the transaction.
 */
interface GasEstimate {
  cpuInstructions: number;
  memoryBytes: number;
  ledgerReads: number;
  ledgerWrites: number;
  fee: string;
}

/**
 * Read the request body, giving up as soon as it passes `maxBytes` so an
 * oversized body is never buffered in full. Returns null when it is too large.
 */
async function readCappedBody(req: Request, maxBytes: number): Promise<string | null> {
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/**
 * Extract the gas estimation from a `simulateTransaction` result. The Soroban
 * RPC reports resource usage under `cost` (CPU instructions + memory bytes)
 * and `result.footprint` (ledger read/write keys), with the estimated fee in
 * `minResourceFee`. Missing fields fall back to zero so the UI always has a
 * complete breakdown to render.
 */
function extractGasEstimate(result: unknown): GasEstimate | null {
  if (!result || typeof result !== "object") return null;
  const r = result as Record<string, unknown>;
  const cost = (r.cost ?? {}) as Record<string, unknown>;
  const footprint = (r.footprint ?? {}) as Record<string, unknown>;
  const readOnly = Array.isArray(footprint.readOnly) ? footprint.readOnly.length : 0;
  const readWrite = Array.isArray(footprint.readWrite) ? footprint.readWrite.length : 0;
  const fee = typeof r.minResourceFee === "string" ? r.minResourceFee : "0";
  return {
    cpuInstructions: Number(cost.cpuInsns ?? 0),
    memoryBytes: Number(cost.memBytes ?? 0),
    ledgerReads: readOnly,
    ledgerWrites: readWrite,
    fee,
  };
}

export const POST = apiRoute(async (req: Request, { params }: Params) => {
  const limited = rateLimitRequest(req, {
    scope: "contract-simulate",
    max: MAX_SIMULATIONS_PER_MINUTE,
  });
  if (limited) return limited;

  if (!isValidContractId(params.id)) {
    return NextResponse.json({ error: "Invalid contract ID format" }, { status: 400 });
  }

  const raw = await readCappedBody(req, MAX_BODY_BYTES);
  if (raw === null) {
    return apiError(413, "PAYLOAD_TOO_LARGE", "Request body too large");
  }

  let body: SimulateBody;
  try {
    body = JSON.parse(raw);
  } catch {
    return apiError(400, "INVALID_JSON", "Invalid JSON body");
  }

  if (!body?.functionName) {
    return apiError(400, "MISSING_PARAMETER", "Missing required field: functionName");
  }

  const args = body.args ?? [];
  if (!Array.isArray(args)) {
    return apiError(400, "INVALID_PARAMETER", "args must be an array");
  }

  // Only check the count when the contract's spec declares the function; without
  // a spec (no WASM, or an RPC failure) the simulation itself decides.
  const wasm = body.types ? null : await getContractWasmInfo(params.id);
  const declared = wasm?.functions.find((f) => f.name === body.functionName);
  if (declared && args.length > declared.inputs.length) {
    return apiError(
      400,
      "INVALID_ARGUMENTS",
      `${declared.name} takes ${declared.inputs.length} argument(s), but ${args.length} were given`
    );
  }

  try {
    const scArgs = args.map((a) => coerceArgInput(a.value, a.type, body.types ?? wasm?.types ?? []));
    const result = await simulateInvocation(params.id, body.functionName, scArgs);
    const gas = extractGasEstimate(result);
    return NextResponse.json(gas ? { ...result, gas } : result);
  } catch (err) {
    return apiError(400, "INVALID_ARGUMENTS", err instanceof Error ? err.message : "Invalid arguments");
  }
});

export const { GET, PUT, PATCH, DELETE } = {
  GET: methodNotAllowed("POST, OPTIONS"),
  PUT: methodNotAllowed("POST, OPTIONS"),
  PATCH: methodNotAllowed("POST, OPTIONS"),
  DELETE: methodNotAllowed("POST, OPTIONS"),
};
