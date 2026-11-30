import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/indexed-db", () => ({
  isIndexerConfigured: vi.fn(() => true),
  getIndexedLedgerContracts: vi.fn(),
}));
vi.mock("@/lib/rate-limit", () => ({ rateLimitRequest: vi.fn(() => null) }));

import { GET } from "./route";
import { getIndexedLedgerContracts, isIndexerConfigured } from "@/lib/indexed-db";
import { encodeCursor } from "@/lib/history-cursor";

const get = (seq: string, query = "") =>
  GET(new Request(`http://localhost/api/ledger/${seq}/contracts${query}`), { params: { seq } });

describe("GET /api/ledger/[seq]/contracts", () => {
  it("returns 503 without an indexer", async () => {
    vi.mocked(isIndexerConfigured).mockReturnValueOnce(false);
    const res = await get("12");
    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe("INDEXER_NOT_CONFIGURED");
  });

  it("returns a page of contracts and passes the cursor on", async () => {
    const contracts = [{ contractId: "C", createdAt: "2026-01-01T00:00:00.000Z" }];
    vi.mocked(getIndexedLedgerContracts).mockResolvedValueOnce({ items: contracts, nextCursor: "n" });
    const cursor = encodeCursor({ ledger: 10, id: "C" });
    const res = await get("12", `?limit=1&cursor=${cursor}`);
    expect(await res.json()).toEqual({ contracts, nextCursor: "n" });
    expect(getIndexedLedgerContracts).toHaveBeenCalledWith(12, {
      limit: 1,
      before: { ledger: 10, id: "C" },
    });
  });

  it("rejects a bad sequence or cursor", async () => {
    expect((await get("12abc")).status).toBe(400);
    expect((await get("4294967296")).status).toBe(400);
    expect((await get("12", "?cursor=nope")).status).toBe(400);
  });
});
