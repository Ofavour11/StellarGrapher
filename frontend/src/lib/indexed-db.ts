import { Pool, type PoolConfig } from "pg";
import { takePage, type HistoryPage, type PageRequest } from "./history-cursor";
import { MAX_INDEXED_LEDGER, type HistoryRange } from "./history-range";

let pool: Pool | undefined;

/** pg's own defaults, pinned here so the pool behaves the same across pg upgrades. */
const DEFAULT_POOL_MAX = 10;
const DEFAULT_IDLE_TIMEOUT_MS = 10_000;

type EnvLike = Record<string, string | undefined>;

function parsePositiveInt(name: string, raw: string | undefined, fallback: number): number {
  const value = raw?.trim();
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer, got ${JSON.stringify(raw)}`);
  }
  return parsed;
}

/**
 * `DATABASE_SSL` turns on TLS for managed Postgres. `no-verify` encrypts without
 * validating the server certificate, for providers whose CA is not in Node's
 * trust store. Unset means no TLS, which is what local compose uses.
 */
function parseSsl(raw: string | undefined): PoolConfig["ssl"] {
  const value = raw?.trim().toLowerCase();
  if (!value || value === "false") return undefined;
  if (value === "true") return true;
  if (value === "no-verify") return { rejectUnauthorized: false };
  throw new Error(`DATABASE_SSL must be "true", "false" or "no-verify", got ${JSON.stringify(raw)}`);
}

/** Build the pool's config from an environment, defaulting to pg's values. */
export function poolConfigFromEnv(env: EnvLike): PoolConfig {
  return {
    connectionString: env.DATABASE_URL,
    max: parsePositiveInt("DATABASE_POOL_MAX", env.DATABASE_POOL_MAX, DEFAULT_POOL_MAX),
    idleTimeoutMillis: parsePositiveInt(
      "DATABASE_IDLE_TIMEOUT_MS",
      env.DATABASE_IDLE_TIMEOUT_MS,
      DEFAULT_IDLE_TIMEOUT_MS
    ),
    ssl: parseSsl(env.DATABASE_SSL),
  };
}

/** Whether a Postgres-backed indexer is configured for this deployment (see indexer/). */
export function isIndexerConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL);
}

function getPool(): Pool {
  if (!pool) pool = new Pool(poolConfigFromEnv(process.env));
  return pool;
}

let pendingPing: Promise<void> | undefined;

/**
 * Throws unless Postgres answers a trivial query. Calls made while one is still
 * waiting share it, so a hung database can't tie up the pool with health checks.
 */
export function pingDatabase(): Promise<void> {
  pendingPing ??= (async () => {
    await getPool().query("SELECT 1");
  })().finally(() => {
    pendingPing = undefined;
  });
  return pendingPing;
}

export interface IndexedInvocation {
  txHash: string;
  ledger: number;
  createdAt: string;
  functionName: string;
  args: unknown;
  successful: boolean;
  sourceAccount: string;
}

/** SQL for the range bounds, bound to parameters $5 to $8. */
const RANGE_SQL = `AND ($5::bigint IS NULL OR ledger >= $5::bigint)
       AND ($6::bigint IS NULL OR ledger <= $6::bigint)
       AND ($7::timestamptz IS NULL OR "createdAt" >= ($7::timestamptz AT TIME ZONE 'UTC'))
       AND ($8::timestamptz IS NULL OR "createdAt" <= ($8::timestamptz AT TIME ZONE 'UTC'))`;

function rangeParams({ ledgerFrom, ledgerTo, startTime, endTime }: HistoryRange = {}) {
  const clamp = (ledger?: number) =>
    ledger === undefined ? null : Math.min(ledger, MAX_INDEXED_LEDGER + 1);
  return [clamp(ledgerFrom), clamp(ledgerTo), startTime ?? null, endTime ?? null];
}

/** The stored return value for a transaction, when the indexer has one. */
export async function getIndexedInvocationReturnValue(txHash: string): Promise<string | null> {
  if (!isIndexerConfigured()) return null;
  const { rows } = await getPool().query(
    `SELECT "returnValue" FROM "Invocation" WHERE "txHash" = $1`,
    [txHash]
  );
  return rows[0]?.returnValue ?? null;
}

/**
 * One page of a contract's invocation history since the indexer started, newest
 * first. `before` continues from the cursor a previous page returned.
 */
export async function getIndexedInvocations(
  contractId: string,
  { limit, before, range }: PageRequest
): Promise<HistoryPage<IndexedInvocation>> {
  if (!isIndexerConfigured()) return { items: [], nextCursor: null };
  const { rows } = await getPool().query(
    `SELECT id, "txHash", ledger, "createdAt", "functionName", args, successful, "sourceAccount"
     FROM "Invocation"
     WHERE "contractId" = $1
       AND ($2::int IS NULL OR (ledger, id) < ($2::int, $3::text))
       ${RANGE_SQL}
     ORDER BY ledger DESC, id DESC
     LIMIT $4`,
    [contractId, before?.ledger ?? null, before?.id ?? null, limit + 1, ...rangeParams(range)]
  );
  const page = takePage(rows, limit);
  return {
    items: page.rows.map((r) => ({
      txHash: r.txHash,
      ledger: r.ledger,
      createdAt: r.createdAt.toISOString(),
      functionName: r.functionName,
      args: r.args,
      successful: r.successful,
      sourceAccount: r.sourceAccount,
    })),
    nextCursor: page.nextCursor,
  };
}

export interface IndexedContract {
  creator: string;
  deploymentLedger: number;
}

/** Creator and deployment ledger for a contract from the indexer, or null when unknown. */
export async function getIndexedContract(contractId: string): Promise<IndexedContract | null> {
  if (!isIndexerConfigured()) return null;
  const { rows } = await getPool().query(
    `SELECT creator, "deploymentLedger" FROM "Contract" WHERE "contractId" = $1`,
    [contractId]
  );
  if (!rows[0]) return null;
  return {
    creator: rows[0].creator,
    deploymentLedger: rows[0].deploymentLedger,
  };
}

export interface IndexedEvent {
  eventId: string;
  type: string;
  topic: string[];
  value: string;
  deployer: string | null;
  salt: string | null;
  wasmHash: string | null;
  txHash: string;
  ledger: number;
  createdAt: string;
}

/**
 * One page of a contract's event history since the indexer started, newest
 * first. `before` continues from the cursor a previous page returned.
 */
export async function getIndexedEvents(
  contractId: string,
  { limit, before, range }: PageRequest
): Promise<HistoryPage<IndexedEvent>> {
  if (!isIndexerConfigured()) return { items: [], nextCursor: null };
  const { rows } = await getPool().query(
    `SELECT id, "eventId", type, topic, value, deployer, salt, "wasmHash", "txHash", ledger, "createdAt"
     FROM "ContractEventRecord"
     WHERE "contractId" = $1
       AND ($2::int IS NULL OR (ledger, id) < ($2::int, $3::text))
       ${RANGE_SQL}
     ORDER BY ledger DESC, id DESC
     LIMIT $4`,
    [contractId, before?.ledger ?? null, before?.id ?? null, limit + 1, ...rangeParams(range)]
  );
  const page = takePage(rows, limit);
  return {
    items: page.rows.map((r) => ({
      eventId: r.eventId,
      type: r.type,
      topic: r.topic,
      value: r.value,
      deployer: r.deployer ?? null,
      salt: r.salt ?? null,
      wasmHash: r.wasmHash ?? null,
      txHash: r.txHash,
      ledger: r.ledger,
      createdAt: r.createdAt.toISOString(),
    })),
    nextCursor: page.nextCursor,
  };
}

export interface IndexedTokenEvent {
  eventId: string;
  tokenContractId: string;
  eventType: string;
  from: string | null;
  to: string | null;
  spender: string | null;
  amount: string;
  txHash: string;
  ledger: number;
  createdAt: string;
}

/**
 * One page of an account's SEP-41 token events (transfer, mint, burn, approve)
 * since the indexer started, newest first. `before` continues from the cursor a
 * previous page returned.
 */
export async function getIndexedTokenTransfers(
  accountId: string,
  { limit, before }: PageRequest
): Promise<HistoryPage<IndexedTokenEvent>> {
  if (!isIndexerConfigured()) return { items: [], nextCursor: null };
  const { rows } = await getPool().query(
    `SELECT id, "eventId", "tokenContractId", "eventType", "from", "to", spender, amount,
            "txHash", ledger, "createdAt"
     FROM "TokenEvent"
     WHERE ("from" = $1 OR "to" = $1)
       AND ($2::int IS NULL OR (ledger, id) < ($2::int, $3::text))
     ORDER BY ledger DESC, id DESC
     LIMIT $4`,
    [accountId, before?.ledger ?? null, before?.id ?? null, limit + 1]
  );
  const page = takePage(rows, limit);
  return {
    items: page.rows.map((r) => ({
      eventId: r.eventId,
      tokenContractId: r.tokenContractId,
      eventType: r.eventType,
      from: r.from,
      to: r.to,
      spender: r.spender,
      amount: r.amount,
      txHash: r.txHash,
      ledger: r.ledger,
      createdAt: r.createdAt.toISOString(),
    })),
    nextCursor: page.nextCursor,
  };
}

export interface IndexedSearchEvent {
  eventId: string;
  contractId: string;
  type: string;
  topic: string[];
  value: string;
  txHash: string;
  ledger: number;
  createdAt: string;
}

/**
 * Full-text search over decoded event topics and values, newest first. Uses the
 * `search_vector` tsvector column the indexer maintains via trigger. Returns an
 * empty list when the indexer is not configured.
 */
export async function searchIndexedEvents(
  query: string,
  limit: number
): Promise<IndexedSearchEvent[]> {
  if (!isIndexerConfigured()) return [];
  const { rows } = await getPool().query(
    `SELECT "eventId", "contractId", type, topic, value, "txHash", ledger, "createdAt"
     FROM "ContractEventRecord"
     WHERE "search_vector" @@ websearch_to_tsquery('simple', $1)
     ORDER BY ts_rank("search_vector", websearch_to_tsquery('simple', $1)) DESC, ledger DESC, id DESC
     LIMIT $2`,
    [query, limit]
  );
  return rows.map((r) => ({
    eventId: r.eventId,
    contractId: r.contractId,
    type: r.type,
    topic: r.topic,
    value: r.value,
    txHash: r.txHash,
    ledger: r.ledger,
    createdAt: r.createdAt.toISOString(),
  }));
}

export interface IndexedStorageEntry {
  durability: string;
  keyDisplay: string;
  valueDisplay: string;
  ledger: number;
}

/**
 * Every storage key the indexer has ever seen for this contract, at its
 * most recent known value — the full-enumeration capability plain RPC
 * access can't provide at all. Only reflects activity since the indexer
 * started (forward-only, no historical backfill).
 */
export async function getIndexedStorageEntries(contractId: string): Promise<IndexedStorageEntry[]> {
  if (!isIndexerConfigured()) return [];
  const { rows } = await getPool().query(
    `SELECT DISTINCT ON (durability, "keyDisplay")
       durability, "keyDisplay", "valueDisplay", ledger, "changeType"
     FROM "StorageChange"
     WHERE "contractId" = $1 AND "changeType" != 'state'
     ORDER BY durability, "keyDisplay", ledger DESC`,
    [contractId]
  );
  return rows
    .filter((r) => r.changeType !== "removed")
    .map((r) => ({
      durability: r.durability,
      keyDisplay: r.keyDisplay,
      valueDisplay: r.valueDisplay,
      ledger: r.ledger,
    }));
}

export interface IndexedStorageKey {
  durability: string;
  key: string;
  /** The ledger of the key's latest change. */
  ledger: number;
}

/** The (durability, key) pair a storage-key cursor continues after, or null when malformed. */
export function parseStorageKeyCursor(id: string): [string, string] | null {
  try {
    const parsed: unknown = JSON.parse(id);
    if (Array.isArray(parsed) && parsed.length === 2 && parsed.every((p) => typeof p === "string")) {
      return [parsed[0], parsed[1]];
    }
  } catch {
    // A cursor from another endpoint holds a plain row id.
  }
  return null;
}

/**
 * One page of the live storage keys the indexer has seen for a contract, ordered
 * by durability then key, so a key updated between pages doesn't move.
 */
export async function getIndexedStorageKeys(
  contractId: string,
  { limit, before }: PageRequest
): Promise<HistoryPage<IndexedStorageKey>> {
  if (!isIndexerConfigured()) return { items: [], nextCursor: null };
  const after = before ? parseStorageKeyCursor(before.id) : null;
  const { rows } = await getPool().query(
    `SELECT durability, "keyDisplay", ledger
     FROM (
       SELECT DISTINCT ON (durability, "keyDisplay")
         durability, "keyDisplay", ledger, "changeType"
       FROM "StorageChange"
       WHERE "contractId" = $1 AND "changeType" != 'state'
         AND ($2::text IS NULL OR (durability, "keyDisplay") > ($2::text, $3::text))
       ORDER BY durability, "keyDisplay", ledger DESC, "changeIndex" DESC
     ) latest
     WHERE "changeType" != 'removed'
     ORDER BY durability, "keyDisplay"
     LIMIT $4`,
    [contractId, after?.[0] ?? null, after?.[1] ?? null, limit + 1]
  );
  const page = takePage(
    rows.map((r) => ({
      durability: r.durability,
      key: r.keyDisplay,
      ledger: r.ledger,
      id: JSON.stringify([r.durability, r.keyDisplay]),
    })),
    limit
  );
  return {
    items: page.rows.map(({ durability, key, ledger }) => ({ durability, key, ledger })),
    nextCursor: page.nextCursor,
  };
}

export interface IndexedAccountContract {
  contractId: string;
  creator: string;
  deployerAccountId: string | null;
  deploymentLedger: number;
  deploymentTxHash: string;
  createdAt: string;
}

/**
 * One page of the contracts an account deployed, newest first. `before`
 * continues from the cursor a previous page returned.
 */
export async function getIndexedAccountContracts(
  accountId: string,
  { limit, before }: PageRequest
): Promise<HistoryPage<IndexedAccountContract>> {
  if (!isIndexerConfigured()) return { items: [], nextCursor: null };
  const { rows } = await getPool().query(
    `SELECT "contractId", creator, "deployerAccountId", "deploymentLedger",
            "deploymentTxHash", "createdAt"
     FROM "Contract"
     WHERE "deployerAccountId" = $1
       AND ($2::int IS NULL OR ("deploymentLedger", "contractId") < ($2::int, $3::text))
     ORDER BY "deploymentLedger" DESC, "contractId" DESC
     LIMIT $4`,
    [accountId, before?.ledger ?? null, before?.id ?? null, limit + 1]
  );
  const page = takePage(
    rows.map((r) => ({ ...r, ledger: r.deploymentLedger, id: r.contractId })),
    limit
  );
  return {
    items: page.rows.map((r) => ({
      contractId: r.contractId,
      creator: r.creator,
      deployerAccountId: r.deployerAccountId,
      deploymentLedger: r.deploymentLedger,
      deploymentTxHash: r.deploymentTxHash,
      createdAt: r.createdAt.toISOString(),
    })),
    nextCursor: page.nextCursor,
  };
}

/**
 * How many distinct contracts were invoked or emitted an event after
 * `sinceLedger`. Null without an indexer, since RPC can't answer this.
 */
export async function countIndexedActiveContracts(sinceLedger: number): Promise<number | null> {
  if (!isIndexerConfigured()) return null;
  const { rows } = await getPool().query(
    `SELECT COUNT(*)::int AS count FROM (
       SELECT "contractId" FROM "Invocation" WHERE ledger > $1
       UNION
       SELECT "contractId" FROM "ContractEventRecord" WHERE ledger > $1
     ) AS active`,
    [sinceLedger]
  );
  return rows[0].count;
}

/**
 * One page of the contracts that existed at a ledger, i.e. were deployed at or
 * before it, newest first. Only covers deployments the indexer has seen.
 */
export async function getIndexedLedgerContracts(
  sequence: number,
  { limit, before }: PageRequest
): Promise<HistoryPage<{ contractId: string; createdAt: string }>> {
  if (!isIndexerConfigured()) return { items: [], nextCursor: null };
  // bigint: ledger sequences are unsigned 32-bit, which can exceed Postgres int.
  const { rows } = await getPool().query(
    `SELECT "contractId", "deploymentLedger", "createdAt"
     FROM "Contract"
     WHERE "deploymentLedger" <= $1::bigint
       AND ($2::int IS NULL OR ("deploymentLedger", "contractId") < ($2::int, $3::text))
     ORDER BY "deploymentLedger" DESC, "contractId" DESC
     LIMIT $4`,
    [sequence, before?.ledger ?? null, before?.id ?? null, limit + 1]
  );
  const page = takePage(
    rows.map((r) => ({ ...r, ledger: r.deploymentLedger, id: r.contractId })),
    limit
  );
  return {
    items: page.rows.map((r) => ({
      contractId: r.contractId,
      createdAt: r.createdAt.toISOString(),
    })),
    nextCursor: page.nextCursor,
  };
}

/** The contract events one transaction emitted, in emission order. */
export async function getIndexedTransactionEvents(
  txHash: string
): Promise<IndexedSearchEvent[]> {
  if (!isIndexerConfigured()) return [];
  // type: skip the indexer's synthesized contract_created rows, which no contract emitted.
  const { rows } = await getPool().query(
    `SELECT "eventId", "contractId", type, topic, value, "txHash", ledger, "createdAt"
     FROM "ContractEventRecord"
     WHERE "txHash" = $1 AND type = 'contract'
     ORDER BY split_part("eventId", '-', 2)::int, "eventIndex"`,
    [txHash]
  );
  return rows.map((r) => ({
    eventId: r.eventId,
    contractId: r.contractId,
    type: r.type,
    topic: r.topic,
    value: r.value,
    txHash: r.txHash,
    ledger: r.ledger,
    createdAt: r.createdAt.toISOString(),
  }));
}

export interface IndexedGap {
  fromLedger: number;
  toLedger: number;
  reason: string;
  createdAt: string;
}

/**
 * Ledger ranges the live indexer skipped without indexing (see indexer's
 * IndexerGap). Gaps apply to every contract, so this is not keyed by contract.
 */
export async function getIndexedGaps(): Promise<IndexedGap[]> {
  if (!isIndexerConfigured()) return [];
  const { rows } = await getPool().query(
    `SELECT "fromLedger", "toLedger", reason, "createdAt"
     FROM "IndexerGap"
     ORDER BY "fromLedger"`
  );
  return rows.map((r) => ({
    fromLedger: r.fromLedger,
    toLedger: r.toLedger,
    reason: r.reason,
    createdAt: r.createdAt.toISOString(),
  }));
}
