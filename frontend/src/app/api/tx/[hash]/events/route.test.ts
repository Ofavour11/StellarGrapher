import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/horizon", () => ({
  getTransaction: vi.fn(),
  isNotFound: (err: { status?: number }) => err.status === 404,
}));
vi.mock("@/lib/soroban", () => ({
  getTransactionEvents: vi.fn(),
  isRpcUnreachableError: () => false,
}));
vi.mock("@/lib/rate-limit", () => ({ rateLimitRequest: vi.fn(() => null) }));

import { GET } from "./route";
import { getTransaction } from "@/lib/horizon";
import { getTransactionEvents } from "@/lib/soroban";
import type { TransactionRecord } from "@/types";

const hash = "a".repeat(64);
const get = () => GET(new Request(`http://localhost/api/tx/${hash}/events`), { params: { hash } });

describe("GET /api/tx/[hash]/events", () => {
  beforeEach(() => {
    vi.mocked(getTransaction).mockResolvedValue({ successful: true } as TransactionRecord);
  });

  it("returns the events as an array", async () => {
    const event = {
      id: `${hash}-0-0`,
      contractId: "C",
      type: "contract",
      topic: ["transfer"],
      value: "1",
      txHash: hash,
      ledger: 5,
      timestamp: "2026-01-01T00:00:00.000Z",
    };
    vi.mocked(getTransactionEvents).mockResolvedValueOnce([event]);
    expect(await (await get()).json()).toEqual([event]);
  });

  it("returns 200 with an empty array when there were no events", async () => {
    vi.mocked(getTransactionEvents).mockResolvedValueOnce([]);
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  it("returns 404 for an unknown transaction", async () => {
    vi.mocked(getTransaction).mockRejectedValueOnce({ status: 404 });
    const res = await get();
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe("TRANSACTION_NOT_FOUND");
  });

  it("returns 410 when the events can no longer be read", async () => {
    vi.mocked(getTransactionEvents).mockResolvedValueOnce(null);
    expect((await get()).status).toBe(410);
  });
});
