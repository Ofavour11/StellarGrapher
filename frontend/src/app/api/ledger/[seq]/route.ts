import { NextResponse } from "next/server";
import { getLedger } from "@/lib/horizon";
import { rateLimitRequest } from "@/lib/rate-limit";
import { apiError } from "@/lib/api-error";
import { apiRoute, methodNotAllowed } from "@/lib/api-route";
import { cacheHeaders, ledgerEtag, notModified } from "@/lib/http-cache";

export const dynamic = "force-dynamic";

interface Params { params: { seq: string } }

export const GET = apiRoute(async (req: Request, { params }: Params) => {
  const limited = rateLimitRequest(req, { scope: "ledger" });
  if (limited) return limited;

  if (!/^\d+$/.test(params.seq)) {
    return apiError(400, "INVALID_LEDGER_SEQUENCE", "Invalid ledger sequence");
  }
  const seq = parseInt(params.seq, 10);
  if (seq > 4_294_967_295) {
    return apiError(400, "INVALID_LEDGER_SEQUENCE", "Invalid ledger sequence");
  }

  try {
    const ledger = await getLedger(seq);
    const etag = ledgerEtag("ledger", ledger.sequence);
    return notModified(req, etag) ?? NextResponse.json(ledger, { headers: cacheHeaders(etag) });
  } catch {
    return apiError(404, "LEDGER_NOT_FOUND", "Ledger not found");
  }
});

export const { POST, PUT, PATCH, DELETE } = {
  POST: methodNotAllowed("GET, OPTIONS"),
  PUT: methodNotAllowed("GET, OPTIONS"),
  PATCH: methodNotAllowed("GET, OPTIONS"),
  DELETE: methodNotAllowed("GET, OPTIONS"),
};
