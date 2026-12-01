import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/soroban", () => ({
  getContractInfo: vi.fn(),
  getContractWasm: vi.fn(),
  getContractWasmInfo: vi.fn(),
  getContractEventsPage: vi.fn(),
  isRpcUnreachableError: () => false,
}));
vi.mock("@/lib/indexed-db", () => ({
  isIndexerConfigured: vi.fn(),
  getIndexedAccountContracts: vi.fn(),
  countIndexedActiveContracts: vi.fn(),
}));
vi.mock("@/lib/horizon", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/horizon")>()),
  getAccount: vi.fn(),
  getLedgerThroughput: vi.fn(),
}));

import { GET as getAccountContracts } from "@/app/api/account/[id]/contracts/route";
import { GET as getWasm } from "@/app/api/contract/[id]/wasm/route";
import { GET as getEvents } from "@/app/api/contract/[id]/events/route";
import { GET as getNetworkStats } from "@/app/api/stats/network/route";
import { getContractEventsPage, getContractInfo, getContractWasm } from "@/lib/soroban";
import { countIndexedActiveContracts, getIndexedAccountContracts, isIndexerConfigured } from "@/lib/indexed-db";
import { getAccount, getLedgerThroughput, HorizonError } from "@/lib/horizon";

const CONTRACT = `C${"A".repeat(55)}`;
const ACCOUNT = `G${"A".repeat(55)}`;
const req = (path: string) => new Request(`http://localhost${path}`);

beforeEach(() => vi.resetAllMocks());

describe("GET /api/account/[id]/contracts (#42)", () => {
  const call = () => getAccountContracts(req("/api/account/x/contracts"), { params: { id: ACCOUNT } });

  it("returns 503 without an indexer", async () => {
    vi.mocked(isIndexerConfigured).mockReturnValue(false);
    expect((await call()).status).toBe(503);
  });

  it("returns 404 for an unknown account", async () => {
    vi.mocked(isIndexerConfigured).mockReturnValue(true);
    vi.mocked(getAccount).mockRejectedValue(new HorizonError(404, "/accounts/x"));
    expect((await call()).status).toBe(404);
    expect(getIndexedAccountContracts).not.toHaveBeenCalled();
  });

  it("lists deployments with a cursor", async () => {
    vi.mocked(isIndexerConfigured).mockReturnValue(true);
    vi.mocked(getIndexedAccountContracts).mockResolvedValue({
      items: [{
        contractId: CONTRACT, creator: ACCOUNT, deployerAccountId: ACCOUNT,
        deploymentLedger: 7, deploymentTxHash: "tx", createdAt: "2026-01-01T00:00:00.000Z",
      }],
      nextCursor: "next",
    });
    expect(await (await call()).json()).toEqual({
      contracts: [{ contractId: CONTRACT, deployedAtLedger: 7, deployedAt: "2026-01-01T00:00:00.000Z" }],
      nextCursor: "next",
    });
  });
});

describe("GET /api/contract/[id]/wasm (#41)", () => {
  const call = () => getWasm(req("/api/contract/x/wasm"), { params: { id: CONTRACT } });

  it("downloads the bytecode", async () => {
    const bytes = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
    vi.mocked(getContractInfo).mockResolvedValue({ executable: "wasm" } as never);
    vi.mocked(getContractWasm).mockResolvedValue(bytes);
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/wasm");
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename="${CONTRACT}.wasm"`);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(bytes);
  });

  it("returns 404 for an unknown contract", async () => {
    vi.mocked(getContractInfo).mockResolvedValue(null);
    expect((await call()).status).toBe(404);
  });
});

describe("GET /api/stats/network (#43)", () => {
  it("combines ledger throughput with the active contract count", async () => {
    vi.mocked(getLedgerThroughput).mockResolvedValue({ latestLedger: 20_000, tps: 12.5, avgLedgerCloseMs: 5000 });
    vi.mocked(countIndexedActiveContracts).mockResolvedValue(3);
    const res = await getNetworkStats(req("/api/stats/network"));
    expect(await res.json()).toEqual({ tps: 12.5, avgLedgerCloseMs: 5000, activeContracts: 3, latestLedger: 20_000 });
    expect(countIndexedActiveContracts).toHaveBeenCalledWith(2720);
  });
});

describe("GET /api/contract/[id]/events (#44)", () => {
  it.each([["", 25], ["?limit=500", 100], ["?limit=10", 10]])("pages with %s", async (query, limit) => {
    vi.mocked(getContractEventsPage).mockResolvedValue({ items: [], nextCursor: null, error: null });
    const res = await getEvents(req(`/api/contract/x/events${query}`), { params: { id: CONTRACT } });
    expect(getContractEventsPage).toHaveBeenCalledWith(CONTRACT, { limit });
    expect(await res.json()).toMatchObject({ nextCursor: null });
  });
});
