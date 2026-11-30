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
