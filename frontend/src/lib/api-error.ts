import { NextResponse } from "next/server";

/** Every code the API can return. Documented in docs/api-reference.md. */
export type ApiErrorCode =
  | "MISSING_PARAMETER"
  | "INVALID_PARAMETER"
  | "INVALID_LEDGER_SEQUENCE"
  | "INVALID_CURSOR"
  | "INVALID_RANGE"
  | "INVALID_SORT"
  | "INVALID_JSON"
  | "INVALID_ARGUMENTS"
  | "INVALID_STORAGE_KEY"
  | "NOT_A_WASM_CONTRACT"
  | "NOT_FOUND"
  | "ACCOUNT_NOT_FOUND"
  | "CONTRACT_NOT_FOUND"
  | "NO_CONTRACT_SPEC"
  | "TRANSACTION_NOT_FOUND"
  | "LEDGER_NOT_FOUND"
  | "STORAGE_ENTRY_NOT_FOUND"
  | "EVENTS_UNAVAILABLE"
  | "METHOD_NOT_ALLOWED"
  | "PAYLOAD_TOO_LARGE"
  | "RATE_LIMITED"
  | "INTERNAL_ERROR"
  | "INDEXER_NOT_CONFIGURED"
  | "RPC_UNREACHABLE"
  | "UPSTREAM_ERROR";

/** The body of every 4xx and 5xx response. */
export interface ApiErrorBody {
  error: {
    code: ApiErrorCode;
    message: string;
    details?: Record<string, unknown>;
  };
}

/** Build a structured error response. */
export function apiError(
  status: number,
  code: ApiErrorCode,
  message: string,
  { details, headers }: { details?: Record<string, unknown>; headers?: Record<string, string> } = {}
): NextResponse<ApiErrorBody> {
  return NextResponse.json(
    { error: { code, message, ...(details ? { details } : {}) } },
    { status, headers }
  );
}
