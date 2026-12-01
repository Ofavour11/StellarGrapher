import { NextResponse } from "next/server";
import { openApiSpec } from "@/lib/openapi";
import { rateLimitRequest } from "@/lib/rate-limit";
import { apiRoute, methodNotAllowed } from "@/lib/api-route";

export const dynamic = "force-dynamic";

export const GET = apiRoute(async (req: Request) => {
  const limited = rateLimitRequest(req, { scope: "openapi" });
  if (limited) return limited;

  // Public and read-only, so any origin (e.g. a hosted Swagger UI) may load it.
  return NextResponse.json(openApiSpec, { headers: { "Access-Control-Allow-Origin": "*" } });
});

export const { POST, PUT, PATCH, DELETE } = {
  POST: methodNotAllowed("GET, OPTIONS"),
  PUT: methodNotAllowed("GET, OPTIONS"),
  PATCH: methodNotAllowed("GET, OPTIONS"),
  DELETE: methodNotAllowed("GET, OPTIONS"),
};
