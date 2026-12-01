/** Ledger-bound data can change with the next ledger, which closes about every 6 seconds. */
export const LEDGER_CACHE_CONTROL = "public, max-age=6";

/**
 * A weak ETag built from the ledger sequences that version a response. Weak,
 * because compression changes the bytes without changing the data.
 */
export function ledgerEtag(kind: string, ...ledgers: (number | undefined)[]): string {
  return `W/"${[kind, ...ledgers.map((ledger) => ledger ?? "x")].join("-")}"`;
}

export function cacheHeaders(etag: string): Record<string, string> {
  return { ETag: etag, "Cache-Control": LEDGER_CACHE_CONTROL };
}

/** Whether `If-None-Match` names this ETag, using the weak comparison RFC 9110 requires. */
function matches(ifNoneMatch: string | null, etag: string): boolean {
/**
 * ETag for a contract's WASM response. The upload ledger alone could repeat
 * (a contract upgraded between two WASMs uploaded in one ledger), so the hash
 * is included. Weak, because compressed and plain bodies share it.
 */
export function wasmEtag(uploadLedger: number, wasmHash: string): string {
  return `W/"${uploadLedger}-${wasmHash.slice(0, 16)}"`;
}

/** Whether an `If-None-Match` header covers `etag`, using weak comparison. */
export function matchesEtag(ifNoneMatch: string | null, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const opaque = (tag: string) => tag.trim().replace(/^W\//, "");
  return ifNoneMatch.split(",").some((tag) => tag.trim() === "*" || opaque(tag) === opaque(etag));
}

/** The 304 to send when the client already holds this version, otherwise null. */
export function notModified(req: Request, etag: string): Response | null {
  if (!matches(req.headers.get("if-none-match"), etag)) return null;
  if (!matchesEtag(req.headers.get("if-none-match"), etag)) return null;
  return new Response(null, { status: 304, headers: cacheHeaders(etag) });
}
