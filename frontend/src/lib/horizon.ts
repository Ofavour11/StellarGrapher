import type { AccountRecord, LedgerRecord, TransactionRecord } from "@/types";
import { config } from "./config";
import { logger } from "./logger";

const BASE_URL = config.horizonUrl;

/**
 * A non-ok response from Horizon, carrying the status so callers can tell
 * "this record doesn't exist" apart from "Horizon didn't answer". `detail` is
 * the problem JSON's explanation of the failure, when Horizon sent one.
 */
export class HorizonError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
    readonly detail?: string
  ) {
    super(`Horizon error ${status}: ${path}${detail ? ` (${detail})` : ""}`);
    this.name = "HorizonError";
  }
}

/** True only when Horizon positively reported the record as missing. */
export function isNotFound(error: unknown): boolean {
  return error instanceof HorizonError && error.status === 404;
}

const REVALIDATE_SHORT = 10;
const REVALIDATE_FINALIZED = 300;

async function get<T>(path: string, revalidate = REVALIDATE_SHORT): Promise<T> {
  const res = await fetch(`${BASE_URL}${path}`, {
    next: { revalidate },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    const detail = await problemDetail(res);
    // A 404 is an ordinary answer ("no such record"), so it stays out of the log.
    if (res.status !== 404) logger.error(`Horizon ${res.status} for ${path}: ${detail ?? "no detail"}`);
    throw new HorizonError(res.status, path, detail);
  }
  return res.json();
}

/**
 * Horizon answers failures with a problem JSON document whose `detail` (or
 * `title`) says what went wrong. A body that isn't JSON has nothing to add.
 */
async function problemDetail(res: Response): Promise<string | undefined> {
  try {
    const problem = (await res.json()) as { title?: string; detail?: string };
    return problem.detail || problem.title || undefined;
  } catch {
    return undefined;
  }
}

/** Throws unless Horizon answers its root endpoint. */
export async function checkHorizonHealth(): Promise<void> {
  const res = await fetch(`${BASE_URL}/`, { cache: "no-store", signal: AbortSignal.timeout(3_000) });
  if (!res.ok) throw new HorizonError(res.status, "/");
}

// Horizon's JSON as it actually arrives. Worth spelling out rather than
// reaching into `any`: Horizon returns several numeric fields as strings
// (anything that can exceed 2^53 — fees, balances, sequence numbers), and
// mapping those straight through produces values that lie about their own
// type. Only the fields Prism reads are modelled.

interface HorizonPage<T> {
  _embedded: { records: T[] };
}

interface HorizonLedger {
  sequence: number;
  hash: string;
  closed_at: string;
  operation_count: number;
  base_fee_in_stroops: number;
  successful_transaction_count: number;
  failed_transaction_count: number;
}

interface HorizonTransaction {
  hash: string;
  ledger: number;
  created_at: string;
  source_account: string;
  /** A string in Horizon's JSON — fees are unbounded. */
  fee_charged: string | number;
  operation_count: number;
  successful: boolean;
  memo?: string | null;
  envelope_xdr: string;
  result_xdr: string;
  paging_token: string;
}

interface HorizonBalance {
  asset_type: string;
  asset_code?: string;
  asset_issuer?: string;
  liquidity_pool_id?: string;
  balance: string;
}

interface HorizonAccount {
  account_id: string;
  /** A string in Horizon's JSON — sequence numbers are int64. */
  sequence: string;
  subentry_count: number;
  last_modified_ledger: number;
  thresholds: { low_threshold: number; med_threshold: number; high_threshold: number };
  flags: {
    auth_required: boolean;
    auth_revocable: boolean;
    auth_immutable: boolean;
    auth_clawback_enabled: boolean;
  };
  balances: HorizonBalance[];
  signers?: unknown[];
}

/** Fetch the most recent closed ledger. */
export async function getLatestLedger(): Promise<LedgerRecord> {
  const data = await get<HorizonPage<HorizonLedger>>("/ledgers?order=desc&limit=1");
  return mapLedger(data._embedded.records[0]);
}

/** Fetch a single ledger by its sequence number. */
export async function getLedger(sequence: number): Promise<LedgerRecord> {
  const data = await get<HorizonLedger>(`/ledgers/${sequence}`, REVALIDATE_FINALIZED);
  return mapLedger(data);
}

/** Fetch a single transaction by its hash. Throws `HorizonError` if it is not found. */
export async function getTransaction(hash: string): Promise<TransactionRecord> {
  const data = await get<HorizonTransaction>(`/transactions/${hash}`, REVALIDATE_FINALIZED);
  return mapTransaction(data);
}

/** Fetch the most recent transactions, newest first. */
export async function getRecentTransactions(limit = 20): Promise<TransactionRecord[]> {
  const data = await get<HorizonPage<HorizonTransaction>>(`/transactions?order=desc&limit=${limit}`);
  return data._embedded.records.map(mapTransaction);
}

export interface TransactionPage {
  items: TransactionRecord[];
  /** Pass back as `cursor` to get the next older page; null at the end of history. */
  nextCursor: string | null;
}

/**
 * Fetch one page of transactions, newest first, starting strictly after
 * `cursor`. A page shorter than `limit` means Horizon has nothing older.
 */
export async function getTransactionsPage(limit = 20, cursor?: string): Promise<TransactionPage> {
  const after = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
  const data = await get<HorizonPage<HorizonTransaction>>(
    `/transactions?order=desc&include_failed=true&limit=${limit}${after}`
  );
  const records = data._embedded.records;
  return {
    items: records.map(mapTransaction),
    nextCursor: records.length < limit ? null : records[records.length - 1].paging_token,
  };
}

export interface RecentFees {
  /** Fee charged, in stroops, for each sampled transaction. */
  fees: number[];
  firstLedger: number | null;
  latestLedger: number | null;
}

/** Fees charged to the latest transactions (200 is the most Horizon returns at once). */
export async function getRecentFees(): Promise<RecentFees> {
  // Cached for less than the 6 s ledger refresh, so each poll can see a new ledger.
  const data = await get<HorizonPage<HorizonTransaction>>(
    "/transactions?order=desc&include_failed=true&limit=200",
    5
  );
  const records = data._embedded.records;
  return {
    fees: records.map((r) => toNumber(r.fee_charged)),
    firstLedger: records[records.length - 1]?.ledger ?? null,
    latestLedger: records[0]?.ledger ?? null,
  };
}

/** Fetch an account by its `G...` address, including balances, signers, and thresholds. */
export async function getAccount(id: string): Promise<AccountRecord> {
  const data = await get<HorizonAccount>(`/accounts/${id}`);
  return mapAccount(data);
}

export interface NetworkPulse {
  sequence: number;
  transactionsPerSecond: number;
  closeTimeSeconds: number;
  operationCount: number;
  baseFee: number;
}

/**
 * A snapshot of network activity derived from the two most recent ledgers.
 * transactionsPerSecond/closeTimeSeconds are single-sample estimates (real
 * numbers, not fabricated) — expect them to be noisy ledger-to-ledger.
 */
export async function getNetworkPulse(): Promise<NetworkPulse> {
  const data = await get<HorizonPage<HorizonLedger>>("/ledgers?order=desc&limit=2");
  const [latest, prev] = data._embedded.records;
  const closeTimeSeconds =
    (new Date(latest.closed_at).getTime() - new Date(prev.closed_at).getTime()) / 1000;
  const txCount = latest.successful_transaction_count + latest.failed_transaction_count;
  return {
    sequence: latest.sequence,
    transactionsPerSecond: closeTimeSeconds > 0 ? txCount / closeTimeSeconds : 0,
    closeTimeSeconds,
    operationCount: latest.operation_count,
    baseFee: latest.base_fee_in_stroops,
  };
}

/** How many recent ledgers the network statistics average over (about two minutes). */
const NETWORK_STATS_LEDGERS = 21;

export interface LedgerThroughput {
  latestLedger: number;
  tps: number;
  avgLedgerCloseMs: number;
}

/**
 * Throughput and close time averaged over the most recent ledgers. The oldest
 * one only marks where the measured interval starts, so its transactions are
 * not counted.
 */
export async function getLedgerThroughput(): Promise<LedgerThroughput> {
  const data = await get<HorizonPage<HorizonLedger>>(
    `/ledgers?order=desc&limit=${NETWORK_STATS_LEDGERS}`,
    5
  );
  const records = data._embedded.records;
  const intervals = records.length - 1;
  const elapsedMs =
    intervals > 0
      ? new Date(records[0].closed_at).getTime() - new Date(records[intervals].closed_at).getTime()
      : 0;
  const transactions = records
    .slice(0, -1)
    .reduce((sum, r) => sum + r.successful_transaction_count + r.failed_transaction_count, 0);
  return {
    latestLedger: records[0].sequence,
    tps: elapsedMs > 0 ? transactions / (elapsedMs / 1000) : 0,
    avgLedgerCloseMs: elapsedMs > 0 ? Math.round(elapsedMs / intervals) : 0,
  };
}

/**
 * Horizon returns int64-capable fields as JSON strings. Prism formats fees as
 * numbers, and every fee is far below 2^53, so converting is safe here —
 * unlike balances, which can exceed it and stay strings all the way to the UI.
 */
function toNumber(value: string | number): number {
  return typeof value === "number" ? value : Number(value);
}

function mapLedger(r: HorizonLedger): LedgerRecord {
  return {
    sequence: r.sequence,
    hash: r.hash,
    closedAt: r.closed_at,
    transactionCount: r.successful_transaction_count + r.failed_transaction_count,
    operationCount: r.operation_count,
    baseFee: r.base_fee_in_stroops,
    successfulTransactionCount: r.successful_transaction_count,
    failedTransactionCount: r.failed_transaction_count,
  };
}

function mapAccount(r: HorizonAccount): AccountRecord {
  return {
    id: r.account_id,
    sequence: r.sequence,
    subentryCount: r.subentry_count,
    lastModifiedLedger: r.last_modified_ledger,
    thresholds: {
      low: r.thresholds.low_threshold,
      med: r.thresholds.med_threshold,
      high: r.thresholds.high_threshold,
    },
    flags: {
      authRequired: r.flags.auth_required,
      authRevocable: r.flags.auth_revocable,
      authImmutable: r.flags.auth_immutable,
      authClawbackEnabled: r.flags.auth_clawback_enabled,
    },
    balances: r.balances.map((b) => ({
      assetType: b.asset_type,
      assetCode: b.asset_code,
      assetIssuer: b.asset_issuer,
      liquidityPoolId: b.liquidity_pool_id,
      balance: b.balance,
    })),
    signerCount: r.signers?.length ?? 0,
  };
}

function mapTransaction(r: HorizonTransaction): TransactionRecord {
  return {
    hash: r.hash,
    ledger: r.ledger,
    createdAt: r.created_at,
    sourceAccount: r.source_account,
    fee: toNumber(r.fee_charged),
    operationCount: r.operation_count,
    successful: r.successful,
    memo: r.memo ?? undefined,
    envelopeXdr: r.envelope_xdr,
    resultXdr: r.result_xdr,
  };
}
