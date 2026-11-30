import { afterEach, describe, expect, it, vi } from "vitest";
import { SorobanDataBuilder, StrKey, rpc, xdr } from "@stellar/stellar-sdk";

vi.mock("./indexed-db", () => ({
  isIndexerConfigured: vi.fn(() => false),
  pingDatabase: vi.fn(),
  getIndexedContract: vi.fn(async () => null),
}));
vi.mock("./horizon", () => ({ checkHorizonHealth: vi.fn(async () => {}) }));

import { GET as getHealth } from "@/app/api/health/route";
import { GET as getWasm } from "@/app/api/contract/[id]/wasm/route";
import { POST as simulate } from "@/app/api/contract/[id]/simulate/route";
import { _clearHealthCacheForTesting } from "./health";
import { isIndexerConfigured, pingDatabase } from "./indexed-db";
import { _clearWasmAbiCacheForTesting, simulateInvocation } from "./soroban";
import { _clearFeeRatesCacheForTesting, nonRefundableFee } from "./soroban-fees";

const CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 1));
const params = { params: { id: CONTRACT_ID } };

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  _clearHealthCacheForTesting();
  _clearWasmAbiCacheForTesting();
  _clearFeeRatesCacheForTesting();
});

describe("GET /api/health (#57)", () => {
  const request = () => new Request("http://localhost/api/health");
  const rpcHealthy = () =>
    vi.spyOn(rpc.Server.prototype, "getHealth").mockResolvedValue({ status: "healthy" } as never);

  it("is ok without an indexer", async () => {
    rpcHealthy();
    const res = await getHealth(request());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: "ok",
      components: { rpc: "ok", horizon: "ok", db: "not_configured" },
    });
  });

  it("is degraded with a 503 when a component fails", async () => {
    rpcHealthy();
    vi.mocked(isIndexerConfigured).mockReturnValueOnce(true);
    vi.mocked(pingDatabase).mockRejectedValueOnce(new Error("refused"));
    const res = await getHealth(request());
    expect(res.status).toBe(503);
    expect((await res.json()).components.db).toBe("down");
  });
});

describe("simulate rate limit (#58)", () => {
  it("returns 429 with Retry-After on the sixth request", async () => {
    const request = () =>
      new Request("http://localhost/api/contract/x/simulate", { method: "POST", body: "{}" });
    for (let i = 0; i < 5; i++) expect((await simulate(request(), params)).status).toBe(400);

    const limited = await simulate(request(), params);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0);

    // The counter belongs to /simulate alone.
    const other = await getWasm(new Request("http://localhost/api/contract/x/wasm"), {
      params: { id: "invalid" },
    });
    expect(other.status).toBe(400);
  });
});

describe("simulation fee breakdown (#59)", () => {
  it("sums the non-refundable charges", () => {
    const rates = {
      perInstructionIncrement: BigInt(25),
      perDiskReadEntry: BigInt(1000),
      perWriteEntry: BigInt(2000),
      perDiskRead1Kb: BigInt(100),
      perWrite1Kb: BigInt(200),
      perHistorical1Kb: BigInt(1024),
      perTxSize1Kb: BigInt(1024),
    };
    const used = {
      instructions: 20_000,
      diskReadEntries: 1,
      writeEntries: 2,
      diskReadBytes: 1024,
      writeBytes: 512,
      transactionSizeBytes: 200,
    };
    // 50 + 3000 + 4000 + 100 + 100 + 500 + 200
    expect(nonRefundableFee(used, rates)).toBe(BigInt(7950));
  });

  // Real XDR config entries, so a wrong SDK accessor name fails here.
  const configEntries = () => {
    const int64 = (n: number) => xdr.Int64.fromString(String(n));
    const zeros = <T>(type: { _fields: [string, unknown][] } & (new (v: never) => T), set = {}) => {
      const values = Object.fromEntries(
        type._fields.map(([name, field]) => {
          const isInt64 = field === xdr.Int64;
          return [name, isInt64 ? int64(0) : 0];
        })
      );
      return new type({ ...values, ...set } as never);
    };
    const entry = (setting: xdr.ConfigSettingEntry) => ({
      val: xdr.LedgerEntryData.configSetting(setting),
    });
    const s = xdr.ConfigSettingEntry;
    return [
      // Deliberately out of request order.
      entry(
        s.configSettingContractBandwidthV0(
          zeros(xdr.ConfigSettingContractBandwidthV0 as never) as never
        )
      ),
      entry(
        s.configSettingContractComputeV0(
          zeros(xdr.ConfigSettingContractComputeV0 as never, {
            feeRatePerInstructionsIncrement: int64(25),
          }) as never
        )
      ),
      entry(
        s.configSettingContractLedgerCostV0(
          zeros(xdr.ConfigSettingContractLedgerCostV0 as never) as never
        )
      ),
      entry(
        s.configSettingContractLedgerCostExtV0(
          zeros(xdr.ConfigSettingContractLedgerCostExtV0 as never) as never
        )
      ),
      entry(
        s.configSettingContractHistoricalDataV0(
          zeros(xdr.ConfigSettingContractHistoricalDataV0 as never) as never
        )
      ),
    ];
  };

  const mockSimulation = () =>
    vi.spyOn(rpc.Server.prototype, "simulateTransaction").mockResolvedValue({
      id: "1",
      latestLedger: 1,
      events: [],
      _parsed: true,
      minResourceFee: "5000",
      transactionData: new SorobanDataBuilder().setResources(20_000, 10, 20).setResourceFee(5000),
      result: { auth: [], retval: xdr.ScVal.scvU32(7) },
    } as never);

  it("reports fees and resources, reading rates from the network config", async () => {
    mockSimulation();
    vi.spyOn(rpc.Server.prototype, "getLedgerEntries").mockResolvedValue({
      entries: configEntries(),
    } as never);

    const result = await simulateInvocation(CONTRACT_ID, "get", []);

    expect(result.feeBreakdown).toEqual({
      inclusionFee: "100",
      resourceFee: "5000",
      refundableFee: "4950",
    });
    expect(result.resources).toEqual({
      instructions: 20_000,
      readBytes: 10,
      writeBytes: 20,
      readEntries: 0,
      writeEntries: 0,
    });
  });

  it("still succeeds, with a null refundableFee, when the rates can't be read", async () => {
    mockSimulation();
    vi.spyOn(rpc.Server.prototype, "getLedgerEntries").mockRejectedValue(new Error("down"));

    const result = await simulateInvocation(CONTRACT_ID, "get", []);

    expect(result.success).toBe(true);
    expect(result.feeBreakdown?.refundableFee).toBeNull();
  });
});

describe("WASM caching (#60)", () => {
  const wasmHash = Buffer.alloc(32, 0xab);
  const etag = `W/"321-${"ab".repeat(8)}"`;
  const mockChain = () => {
    vi.spyOn(rpc.Server.prototype, "getContractData").mockResolvedValue({
      val: {
        contractData: () => ({
          val: () => ({
            instance: () => ({
              executable: () => ({
                switch: () => ({ name: "contractExecutableWasm" }),
                wasmHash: () => wasmHash,
              }),
              storage: () => [],
            }),
          }),
        }),
      },
    } as never);
    vi.spyOn(rpc.Server.prototype, "getLedgerEntries").mockResolvedValue({
      entries: [{ lastModifiedLedgerSeq: 321 }],
    } as never);
    return vi
      .spyOn(rpc.Server.prototype, "getContractWasmByContractId")
      .mockResolvedValue(Buffer.alloc(100) as never);
  };
  const request = (headers?: Record<string, string>) =>
    new Request("http://localhost/api/contract/x/wasm", { headers });

  it("sets Cache-Control and an ETag from the upload ledger", async () => {
    mockChain();
    const res = await getWasm(request(), params);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=3600, immutable");
    expect(res.headers.get("ETag")).toBe(etag);
  });

  it("answers a matching If-None-Match with 304 without fetching the WASM", async () => {
    const download = mockChain();
    const res = await getWasm(request({ "If-None-Match": etag }), params);
    expect(res.status).toBe(304);
    expect(download).not.toHaveBeenCalled();
  });
});
