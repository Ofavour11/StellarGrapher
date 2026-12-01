import { Account, Address, BASE_FEE, Contract, Keypair, Networks, StrKey, TransactionBuilder, rpc, xdr, type Transaction } from "@stellar/stellar-sdk";
import type {
  ContractEvent,
  ContractInfo,
  ContractWasmInfo,
  InvocationHistoryItem,
  StorageEntry,
} from "@/types";
import {
  decodeInvocation,
  hasContractSpec,
  parseContractEvents,
  parseContractSpec,
  parseContractTypes,
  scValToDisplay,
} from "./xdr";
import { config } from "./config";
import { logger } from "./logger";
import { parseWasmSections } from "./wasm-sections";
import { getFeeRates, nonRefundableFee } from "./soroban-fees";
import { MAX_TTL_IDS } from "./ttl";
import { isWithinTimeRange, type HistoryRange } from "./history-range";
import type { HistoryPage, PageRequest } from "./history-cursor";
import { EVENT_PAGE_SIZE, INVOCATION_PAGE_SIZE } from "./contract-lists";
import {
  isIndexerConfigured,
  getIndexedContract,
  getIndexedInvocations,
  getIndexedEvents,
  getIndexedStorageEntries,
  getIndexedInvocationReturnValue,
  searchIndexedEvents,
  getIndexedTransactionEvents,
  type IndexedSearchEvent,
} from "./indexed-db";

const RPC_URL = config.sorobanRpcUrl;

let _server: rpc.Server | undefined;
function server(): rpc.Server {
  if (!_server) _server = new rpc.Server(RPC_URL, { timeout: 10_000 });
  return _server;
}

export function isRpcUnreachableError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|fetch failed|network|unreachable|timeout|socket hang up/i.test(
    message,
  );
}

/**
 * Read a contract's on-chain instance: executable kind (WASM vs. built-in
 * Stellar asset), WASM hash, TTL, instance storage, and asset details. Returns
 * null when the instance entry cannot be read. Enriched with indexer-sourced
 * creator/deployment info when the indexer is configured.
 */
export async function getContractInfo(contractId: string): Promise<ContractInfo | null> {
  let info: ContractInfo;
  try {
    const entry = await server().getContractData(
      contractId,
      xdr.ScVal.scvLedgerKeyContractInstance(),
      rpc.Durability.Persistent
    );
    const instance = entry.val.contractData().val().instance();
    const executable = instance.executable();
    const isWasm = executable.switch().name === "contractExecutableWasm";
    const instanceStorage: StorageEntry[] = (instance.storage() ?? []).map((e) => ({
      key: scValToDisplay(e.key()),
      value: scValToDisplay(e.val()),
      durability: "instance" as const,
    }));

    const assetDetails: { name?: string; symbol?: string; decimals?: number } = {};
    if (!isWasm) {
      for (const entry of instanceStorage) {
        if (entry.key === "name") assetDetails.name = entry.value;
        if (entry.key === "symbol") assetDetails.symbol = entry.value;
        if (entry.key === "decimals") {
          const dec = Number(entry.value);
          if (!isNaN(dec)) assetDetails.decimals = dec;
        }
      }
    }

    info = {
      executable: isWasm ? "wasm" : "stellar_asset",
      wasmHash: isWasm ? executable.wasmHash().toString("hex") : undefined,
      liveUntilLedgerSeq: entry.liveUntilLedgerSeq,
      lastModifiedLedgerSeq: entry.lastModifiedLedgerSeq,
      instanceStorage,
      assetDetails: !isWasm && (assetDetails.name || assetDetails.symbol || assetDetails.decimals !== undefined) 
        ? assetDetails 
        : undefined,
    };
  } catch (error) {
    if (isRpcUnreachableError(error)) throw error;
    return null;
  }

  let ttl: number | undefined;
  if (info.liveUntilLedgerSeq !== undefined) {
    try {
      const latest = await server().getLatestLedger();
      ttl = Math.max(0, info.liveUntilLedgerSeq - latest.sequence);
    } catch (err) {
      logger.warn("[soroban] could not fetch latest ledger for contract TTL", err);
    }
  }

  const indexed = await getIndexedContract(contractId);
  return {
    ...info,
    ttl,
    creator: indexed?.creator,
    deploymentLedger: indexed?.deploymentLedger,
  };
}

/**
 * Remaining TTL in ledgers for several contracts' instance entries, in one RPC
 * call. Contracts the RPC doesn't return are left out, as is everything when
 * the lookup fails.
 */
export async function getContractTtls(contractIds: string[]): Promise<Record<string, number>> {
  const ids = Array.from(new Set(contractIds))
    .filter((id) => StrKey.isValidContract(id))
    .slice(0, MAX_TTL_IDS);
  if (ids.length === 0) return {};
  try {
    const res = await server().getLedgerEntries(...ids.map((id) => new Contract(id).getFootprint()));
    const ttls: Record<string, number> = {};
    for (const entry of res.entries) {
      if (entry.liveUntilLedgerSeq === undefined) continue;
      const id = Address.fromScAddress(entry.key.contractData().contract()).toString();
      ttls[id] = Math.max(0, entry.liveUntilLedgerSeq - res.latestLedger);
    }
    return ttls;
  } catch (err) {
    logger.warn("[soroban] could not fetch contract TTLs", err);
    return {};
  }
}

/** The input kinds the storage-key lookup form accepts. */
export type StorageKeyKind = "symbol" | "string" | "u32" | "address";

/** Parse a raw storage-key input string into an ScVal of the given kind. */
export function parseStorageKeyInput(raw: string, kind: StorageKeyKind): xdr.ScVal {
  switch (kind) {
    case "symbol":
      return xdr.ScVal.scvSymbol(raw);
    case "string":
      return xdr.ScVal.scvString(raw);
    case "u32":
      return xdr.ScVal.scvU32(Number(raw));
    case "address":
      return new Address(raw).toScVal();
  }
}

/** Point-lookup a single storage entry by key and durability. Returns null when absent. */
export async function lookupStorageEntry(
  contractId: string,
  key: xdr.ScVal,
  durability: "persistent" | "temporary"
): Promise<StorageEntry | null> {
  try {
    const entry = await server().getContractData(
      contractId,
      key,
      durability === "temporary" ? rpc.Durability.Temporary : rpc.Durability.Persistent
    );
    return {
      key: scValToDisplay(key),
      value: scValToDisplay(entry.val.contractData().val()),
      durability,
    };
  } catch {
    return null;
  }
}

/** Enumerate every storage key the indexer has seen for a contract. Empty without an indexer. */
export async function getFullStorageEntries(contractId: string): Promise<StorageEntry[]> {
  if (!isIndexerConfigured()) return [];
  const indexed = await getIndexedStorageEntries(contractId);
  return indexed.map((e) => ({
    key: e.keyDisplay,
    value: e.valueDisplay,
    durability: e.durability as StorageEntry["durability"],
  }));
}

/**
 * Cache of parsed WASM ABI results keyed by the WASM hash (hex string). A
 * WASM with a given hash is immutable on-chain, so the parsed result never
 * changes. The cache is bounded to 200 entries; the oldest entry is evicted
 * when the cap is reached.
 */
const wasmAbiCache = new Map<string, ContractWasmInfo>();
const WASM_CACHE_MAX = 200;

/** Fetch WASM bytecode size and best-effort parse its embedded ABI (contract spec), if any. */
export async function getContractWasmInfo(contractId: string): Promise<ContractWasmInfo | null> {
  try {
    // Read the WASM hash from the contract instance entry first so we can
    // serve a cache hit without downloading the bytecode at all.
    const info = await getContractInfo(contractId);
    if (info?.wasmHash && wasmAbiCache.has(info.wasmHash)) {
      return wasmAbiCache.get(info.wasmHash)!;
    }

    const wasm = await server().getContractWasmByContractId(contractId);
    const result: ContractWasmInfo = {
      size: wasm.length,
      hasSpec: hasContractSpec(wasm),
      sections: parseWasmSections(wasm),
      functions: parseContractSpec(wasm),
      events: parseContractEvents(wasm),
      types: parseContractTypes(wasm),
    };

    if (info?.wasmHash) {
      if (wasmAbiCache.size >= WASM_CACHE_MAX) {
        // Evict the oldest entry (Map preserves insertion order).
        const firstKey = wasmAbiCache.keys().next().value;
        if (firstKey !== undefined) wasmAbiCache.delete(firstKey);
      }
      wasmAbiCache.set(info.wasmHash, result);
    }

    return result;
  } catch {
    return null;
  }
}

/** A WASM contract's raw bytecode. Throws when the RPC node can't supply it. */
export async function getContractWasm(contractId: string): Promise<Buffer> {
  return server().getContractWasmByContractId(contractId);
}

const wasmUploadLedgerCache = new Map<string, number>();

/**
 * The ledger that wrote the WASM's code entry, i.e. when it was uploaded (or
 * last restored from the archive). Null when it can't be read.
 */
export async function getWasmUploadLedger(wasmHash: string): Promise<number | null> {
  const known = wasmUploadLedgerCache.get(wasmHash);
  if (known !== undefined) return known;
  try {
    const key = xdr.LedgerKey.contractCode(
      new xdr.LedgerKeyContractCode({ hash: Buffer.from(wasmHash, "hex") })
    );
    const { entries } = await server().getLedgerEntries(key);
    const ledger = entries[0]?.lastModifiedLedgerSeq;
    if (ledger === undefined) return null;
    if (wasmUploadLedgerCache.size >= WASM_CACHE_MAX) {
      const oldest = wasmUploadLedgerCache.keys().next().value;
      if (oldest !== undefined) wasmUploadLedgerCache.delete(oldest);
    }
    wasmUploadLedgerCache.set(wasmHash, ledger);
    return ledger;
  } catch (err) {
    console.warn("[soroban] could not read the WASM upload ledger", err);
    return null;
  }
}

/** Throws unless the Soroban RPC node answers and reports itself healthy. */
export async function checkRpcHealth(): Promise<void> {
  const { status } = await server().getHealth();
  if (status !== "healthy") throw new Error(`Soroban RPC reports status "${status}"`);

}

/** Exported for testing only — clears the in-memory WASM ABI cache. */
export function _clearWasmAbiCacheForTesting(): void {
  wasmAbiCache.clear();
  wasmUploadLedgerCache.clear();
}

/**
 * Fetch recent events emitted by a contract. Uses the indexer's full
 * (forward-only, since-launch) history when one is configured
 * (DATABASE_URL set); otherwise falls back to the RPC node's retention
 * window (public nodes typically retain ~24h) — not full history.
 */
export async function getContractEvents(contractId: string, limit = EVENT_PAGE_SIZE): Promise<ContractEvent[]> {
  return (await getContractEventsPage(contractId, { limit })).items;
}

export interface ContractEventsPage extends HistoryPage<ContractEvent> {
  /**
   * Human-readable reason the RPC lookup failed, or null on success. Kept
   * separate from `items` so an RPC outage isn't mistaken for a contract that
   * genuinely emitted no events.
   */
  error: string | null;
}

/**
 * One page of a contract's events, newest first. The indexer's history pages
 * by cursor. The RPC fallback only has its retention window, so it returns that
 * window once and never offers a next page; it has nothing older to continue to.
 */
export async function getContractEventsPage(
  contractId: string,
  request: PageRequest
): Promise<ContractEventsPage> {
  if (isIndexerConfigured()) {
    const indexed = await getIndexedEvents(contractId, request);
    return {
      items: indexed.items.map((e) => ({
        id: e.eventId,
        contractId,
        type: e.type,
        topic: e.topic,
        value: e.value,
        deployer: e.deployer,
        salt: e.salt,
        wasmHash: e.wasmHash,
        txHash: e.txHash,
        ledger: e.ledger,
        timestamp: e.createdAt,
      })),
      nextCursor: indexed.nextCursor,
      error: null,
    };
  }
  if (request.before) return { items: [], nextCursor: null, error: null };
  return { ...(await getContractEventsFromRpc(contractId, request.limit, request.range)), nextCursor: null };
}

/**
 * Full-text search over decoded event topics and values. Only the indexer has
 * the decoded history to search, so this returns nothing when it is not
 * configured.
 */
export async function searchEvents(query: string, limit = 20): Promise<ContractEvent[]> {
  if (!isIndexerConfigured()) return [];
  return (await searchIndexedEvents(query, limit)).map(fromIndexedEvent);
}

function fromIndexedEvent(e: IndexedSearchEvent): ContractEvent {
  return {
    id: e.eventId,
    contractId: e.contractId,
    type: e.type,
    topic: e.topic,
    value: e.value,
    txHash: e.txHash,
    ledger: e.ledger,
    timestamp: e.createdAt,
  };
}

/**
 * The contract events one transaction emitted. Reads the RPC node, falling back
 * to the indexer for transactions outside its retention window. Returns null
 * when neither has them, and throws if the RPC fails and the indexer can't help.
 */
export async function getTransactionEvents(txHash: string): Promise<ContractEvent[] | null> {
  let rpcFailure: { error: unknown } | undefined;
  try {
    const res = await server().getTransaction(txHash);
    if (res.status !== rpc.Api.GetTransactionStatus.NOT_FOUND) {
      const timestamp = new Date(res.createdAt * 1000).toISOString();
      // Grouped by operation; ids match the ones the indexer assigns.
      return res.events.contractEventsXdr.flatMap((events, opIndex) =>
        events.flatMap((event, eventIndex) => {
          const contractId = event.contractId() as unknown as Buffer | null;
          if (event.type().name !== "contract" || !contractId) return [];
          const body = event.body().v0();
          return [
            {
              id: `${txHash}-${opIndex}-${eventIndex}`,
              contractId: StrKey.encodeContract(contractId),
              type: "contract",
              topic: body.topics().map(scValToDisplay),
              value: scValToDisplay(body.data()),
              txHash,
              ledger: res.ledger,
              timestamp,
            },
          ];
        })
      );
    }
  } catch (error) {
    rpcFailure = { error };
  }

  const indexed = await getIndexedTransactionEvents(txHash);
  if (indexed.length > 0) return indexed.map(fromIndexedEvent);
  if (rpcFailure) throw rpcFailure.error;
  return null;
}

interface RpcEventsResult {
  items: ContractEvent[];
  error: string | null;
}

/** The most events one getEvents call may return. */
const RPC_MAX_EVENTS = 10_000;

async function getContractEventsFromRpc(
  contractId: string,
  limit: number,
  range: HistoryRange = {}
): Promise<RpcEventsResult> {
  try {
    const s = server();
    const latest = await s.getLatestLedger();
    const startLedger = Math.max(1, latest.sequence - 17280, range.ledgerFrom ?? 1);
    const lastLedger = Math.min(latest.sequence, range.ledgerTo ?? latest.sequence);
    // The range lies wholly outside the retention window.
    if (startLedger > lastLedger) return { items: [], error: null };
    // RPC can't filter by time, so fetch as much as it allows and filter here.
    const byTime = Boolean(range.startTime || range.endTime);
    const res = await s.getEvents({
      startLedger,
      // endLedger is exclusive.
      ...(lastLedger < latest.sequence ? { endLedger: lastLedger + 1 } : {}),
      filters: [{ type: "contract", contractIds: [contractId] }],
      limit: byTime ? RPC_MAX_EVENTS : limit,
    });
    const items = res.events
      .filter((e) => isWithinTimeRange(e.ledgerClosedAt, range))
      .slice(0, limit)
      .map((e) => ({
        id: e.id,
        contractId,
        type: e.type,
        topic: e.topic.map(scValToDisplay),
        value: scValToDisplay(e.value),
        txHash: e.txHash,
        ledger: e.ledger,
        timestamp: e.ledgerClosedAt,
      }))
      .reverse();
    return { items, error: null };
  } catch (err) {
    return {
      items: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** Fetch the most recent invocations for a contract (see getInvocationHistoryPage for paging). */
export async function getInvocationHistory(
  contractId: string,
  limit = INVOCATION_PAGE_SIZE
): Promise<InvocationHistoryItem[]> {
  return (await getInvocationHistoryPage(contractId, { limit })).items;
}

/** One page of a contract's invocation history. The RPC fallback pages as getContractEventsPage does. */
export async function getInvocationHistoryPage(
  contractId: string,
  request: PageRequest
): Promise<HistoryPage<InvocationHistoryItem>> {
  if (isIndexerConfigured()) {
    const indexed = await getIndexedInvocations(contractId, request);
    return {
      items: indexed.items.map((i) => ({
        txHash: i.txHash,
        ledger: i.ledger,
        timestamp: i.createdAt,
        functionName: i.functionName,
        args: Array.isArray(i.args) ? i.args.map((a) => String(a)) : undefined,
        successful: i.successful,
      })),
      nextCursor: indexed.nextCursor,
    };
  }
  if (request.before) return { items: [], nextCursor: null };
  const items = await getInvocationHistoryFromRpc(contractId, request.limit, request.range);
  return { items, nextCursor: null };
}

async function getInvocationHistoryFromRpc(
  contractId: string,
  limit: number,
  range?: HistoryRange
): Promise<InvocationHistoryItem[]> {
  const { items: events } = await getContractEventsFromRpc(contractId, 200, range);
  const txHashes = Array.from(new Set(events.map((e) => e.txHash))).slice(0, limit);

  const CONCURRENCY = 4;
  const items: (InvocationHistoryItem | null)[] = [];
  for (let i = 0; i < txHashes.length; i += CONCURRENCY) {
    const batch = txHashes.slice(i, i + CONCURRENCY);
    const results = await Promise.all(
      batch.map(async (txHash): Promise<InvocationHistoryItem | null> => {
        try {
          const res = await server().getTransaction(txHash);
          if (res.status === rpc.Api.GetTransactionStatus.NOT_FOUND) return null;
          const invocation = decodeInvocation(res.envelopeXdr);
          return {
            txHash,
            ledger: res.ledger,
            timestamp: new Date(res.createdAt * 1000).toISOString(),
            functionName: invocation?.functionName,
            args: invocation?.args,
            successful: res.status === rpc.Api.GetTransactionStatus.SUCCESS,
          };
        } catch {
          return null;
        }
      })
    );
    items.push(...results);
  }

  return items
    .filter((i): i is InvocationHistoryItem => i !== null)
    .sort((a, b) => b.ledger - a.ledger);
}

/** Resolve a transaction's decoded return value, preferring the indexer's stored copy. */
export async function getInvocationReturnValue(txHash: string): Promise<string | null> {
  const indexed = await getIndexedInvocationReturnValue(txHash);
  if (indexed !== null) return indexed;

  try {
    const res = await server().getTransaction(txHash);
    if (res.status !== rpc.Api.GetTransactionStatus.SUCCESS) return null;
    return res.returnValue ? scValToDisplay(res.returnValue) : null;
  } catch {
    return null;
  }
}

export interface NetworkActivityItem {
  contractId: string;
  topic: string;
  txHash: string;
  ledger: number;
  timestamp: string;
}

/** Fetch the most recent contract events across the whole network (for the activity feed). */
export async function getRecentNetworkActivity(limit = 5): Promise<NetworkActivityItem[]> {
  try {
    const s = server();
    const latest = await s.getLatestLedger();
    const res = await s.getEvents({
      startLedger: Math.max(1, latest.sequence - 100),
      filters: [{ type: "contract" }],
      limit,
    });
    return res.events
      .map((e) => ({
        contractId: e.contractId?.toString() ?? "",
        topic: e.topic[0] ? scValToDisplay(e.topic[0]) : "event",
        txHash: e.txHash,
        ledger: e.ledger,
        timestamp: e.ledgerClosedAt,
      }))
      .reverse();
  } catch {
    return [];
  }
}

export interface SimulationResult {
  success: boolean;
  returnValue?: string;
  error?: string;
  resourceFeeStroops?: string;
  instructions?: number;
  feeBreakdown?: FeeBreakdown;
  resources?: SimulationResources;
}

/** Fees in stroops. */
export interface FeeBreakdown {
  /** The network's minimum inclusion fee; busy ledgers can require more. */
  inclusionFee: string;
  /** The whole resource fee, including its refundable part. */
  resourceFee: string;
  /**
   * The part of the resource fee that pays for rent, events and the return
   * value, with any excess returned. Null when the network's fee rates can't be read.
   */
  refundableFee: string | null;
}

export interface SimulationResources {
  instructions: number;
  readBytes: number;
  writeBytes: number;
  /** Ledger entries in the read-only footprint. */
  readEntries: number;
  /** Ledger entries in the read-write footprint. */
  writeEntries: number;
}

/** One signature on a transaction envelope: hint, length prefix and ed25519 signature. */
const SIGNATURE_BYTES = 72;

/**
 * The resource fee less its non-refundable part, which is derived from the
 * network's fee rates since `simulateTransaction` doesn't report the split.
 */
async function estimateRefundableFee(
  tx: Transaction,
  sim: rpc.Api.SimulateTransactionSuccessResponse
): Promise<string | null> {
  try {
    const rates = await getFeeRates(server());
    const data = sim.transactionData.build();
    const resources = data.resources();
    const footprint = resources.footprint();
    // Contract data and code are held in memory; only other entries, and
    // archived ones being restored, are charged as disk reads.
    const classicEntries = [...footprint.readOnly(), ...footprint.readWrite()].filter(
      (key) => !["contractData", "contractCode"].includes(key.switch().name)
    ).length;
    const ext = data.ext();
    const restored = ext.switch() === 1 ? ext.resourceExt().archivedSorobanEntries().length : 0;
    const signedSize =
      rpc.assembleTransaction(tx, sim).build().toEnvelope().toXDR().length + SIGNATURE_BYTES;

    const refundable =
      BigInt(sim.minResourceFee) -
      nonRefundableFee(
        {
          instructions: resources.instructions(),
          diskReadEntries: classicEntries + restored,
          writeEntries: footprint.readWrite().length,
          diskReadBytes: resources.diskReadBytes(),
          writeBytes: resources.writeBytes(),
          transactionSizeBytes: signedSize,
        },
        rates
      );
    return String(refundable > BigInt(0) ? refundable : BigInt(0));
  } catch (err) {
    console.warn("[soroban] could not estimate the refundable fee", err);
    return null;
  }
}

/**
 * Simulate a read-only contract call against the configured network and return
 * its result, fee breakdown, and resource usage. Never mutates state; a failed
 * simulation is reported with `success: false` and an `error` message.
 */
export async function simulateInvocation(
  contractId: string,
  functionName: string,
  args: xdr.ScVal[]
): Promise<SimulationResult> {

  try {
    const passphrases: Record<typeof config.network, string> = {
      mainnet: Networks.PUBLIC,
      testnet: Networks.TESTNET,
      futurenet: Networks.FUTURENET,
    };
    const network = passphrases[config.network];
    const source = new Account(Keypair.random().publicKey(), "0");
    const contract = new Contract(contractId);
    const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: network })
      .addOperation(contract.call(functionName, ...args))
      .setTimeout(30)
      .build();

    const sim = await server().simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      return { success: false, error: sim.error };
    }
    const resources = sim.transactionData.build().resources();
    const footprint = resources.footprint();
    return {
      success: true,
      returnValue: sim.result?.retval ? scValToDisplay(sim.result.retval) : undefined,
      resourceFeeStroops: String(sim.minResourceFee),
      instructions: resources.instructions(),
      feeBreakdown: {
        inclusionFee: BASE_FEE,
        resourceFee: String(sim.minResourceFee),
        refundableFee: await estimateRefundableFee(tx, sim),
      },
      resources: {
        instructions: resources.instructions(),
        readBytes: resources.diskReadBytes(),
        writeBytes: resources.writeBytes(),
        readEntries: footprint.readOnly().length,
        writeEntries: footprint.readWrite().length,
      },
    };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}
