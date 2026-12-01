# Prism API Reference

Prism's frontend exposes a small, read-only JSON API under `/api/*`. It is the
same API the explorer UI calls, so it is stable enough to build against. This
page documents the available endpoints and, in detail, the rate-limiting model
downstream consumers must implement back-off around.

Responses are JSON (the CSV exports excepted). Errors always use the
[structured error shape](#errors) with an appropriate HTTP status code.

## Endpoints

| Method | Path                                   | Description                                                        |
| ------ | -------------------------------------- | ------------------------------------------------------------------ |
| `GET`  | `/api/health`                          | Status of the RPC, Horizon and Postgres components.                |
| `GET`  | `/api/ledger/[seq]`                    | A single ledger by sequence number.                                |
| `GET`  | `/api/tx/[hash]`                       | A single transaction by hash.                                      |
| `GET`  | `/api/tx/[hash]/events`                | Contract events one transaction emitted.                           |
| `GET`  | `/api/ledger/[seq]/contracts`          | Paginated contracts existing at a ledger (requires the indexer).   |
| `GET`  | `/api/openapi.json`                    | OpenAPI 3.1 spec of the API.                                       |
| `GET`  | `/api/contract/[id]`                   | Contract metadata: executable, storage summary, deployment info.   |
| `GET`  | `/api/contract/[id]/storage`           | Point lookups of contract storage by key.                          |
| `GET`  | `/api/contract/[id]/storage/full`      | Full storage-key enumeration (requires the indexer).               |
| `GET`  | `/api/contract/[id]/storage/keys`      | Paginated storage keys (requires the indexer).                     |
| `GET`  | `/api/contract/[id]/invocations`       | Paginated invocation history (cursor-based).                       |
| `GET`  | `/api/contract/[id]/events`            | Paginated emitted events (cursor-based).                           |
| `GET`  | `/api/contract/[id]/wasm`              | Download the raw WASM bytecode.                                    |
| `POST` | `/api/contract/[id]/simulate`          | Read-only contract simulation (dry run).                           |
| `GET`  | `/api/contract/[id]/abi`               | Functions, events and errors from the contract's spec.             |
| `GET`  | `/api/account/[id]/contracts`          | Paginated contracts deployed by an account (requires the indexer). |
| `GET`  | `/api/stats/network`                   | Aggregated network statistics.                                     |
| `GET`  | `/api/search?q=<term>`                 | Categorised search hits.                                           |

Paginated endpoints accept `?limit=` and `?cursor=` query parameters; see
[ADR 0001](../adr/0001-cursor-based-pagination.md) for why pagination is
cursor-based rather than offset-based.

## Contract events

`GET /api/contract/[id]/events?limit=<n>&cursor=<token>` returns
`{ "events": [], "nextCursor": null, "error": null }`. `limit` defaults to 25
and is capped at 100. Pass `nextCursor` back as `cursor` for the next older
page; it is `null` on the last page. Without an indexer the RPC node's retention
window cannot be paged, so one page is returned and `nextCursor` is always
`null`.

## Contract WASM

`GET /api/contract/[id]/wasm` returns the bytecode as `application/wasm`, with
`Content-Disposition: attachment; filename="<id>.wasm"`:

```sh
curl -o contract.wasm http://localhost:3000/api/contract/<id>/wasm
```

`?format=json` returns the size and parsed spec instead.

## Account contracts

`GET /api/account/[id]/contracts?limit=<n>&cursor=<token>` (default 20, at most
100) lists the contracts an account deployed, newest first:

```json
{
  "contracts": [{ "contractId": "C...", "deployedAtLedger": 4064026, "deployedAt": "2026-11-01T00:00:00.000Z" }],
  "nextCursor": null
}
```

## Filtering events and invocations

`/api/contract/[id]/events` and `/api/contract/[id]/invocations` (CSV exports
included) accept one of two ranges. Both ends are inclusive and either may be
omitted.

| Parameter    | Value                            |
| ------------ | -------------------------------- |
| `ledgerFrom` | Lowest ledger sequence.          |
| `ledgerTo`   | Highest ledger sequence.         |
| `startTime`  | Earliest close time, ISO 8601.   |
| `endTime`    | Latest close time, ISO 8601.     |

Times are a date (`2026-01-31`, meaning midnight UTC) or a date-time with an
offset (`2026-01-31T12:00:00Z`). Encode a `+` offset as `%2B`.

Mixing a ledger range with a time range, a malformed value, or a start after its
end answers `400` with `INVALID_RANGE`. Keep the same range parameters on each
request when following `nextCursor`.

```sh
curl 'http://localhost:3000/api/contract/<id>/events?ledgerFrom=1000&ledgerTo=2000'
curl 'http://localhost:3000/api/contract/<id>/invocations?startTime=2026-01-01T00:00:00Z'
```

Without an indexer, a range only searches the RPC node's retention window. A
time range there searches at most the first 10,000 events in the window, and
invocations are derived from at most 200 matching events.

## Storage keys

`GET /api/contract/[id]/storage/keys` lists the live storage keys the indexer has
observed, ordered by durability then key. It takes `limit` (default 50, max 100)
and `cursor`.

```json
{
  "keys": [{ "durability": "persistent", "key": "Admin", "ledger": 4064026 }],
  "nextCursor": null
}
```

Without an indexer it answers `503` with `{ "error": "indexer required" }`, which
does not use the [structured error shape](#errors).
It requires the indexer and answers `503` without one, or `404` with
`ACCOUNT_NOT_FOUND` for an unknown account.

## Network statistics

`GET /api/stats/network`:

```json
{ "tps": 42.5, "avgLedgerCloseMs": 5800, "activeContracts": 128, "latestLedger": 4064026 }
```

`tps` (successful and failed transactions) and `avgLedgerCloseMs` are averaged
over the last 20 ledger intervals. `activeContracts` counts contracts invoked or
emitting events in the last 17,280 ledgers (about 24 hours), as seen by the
indexer, and is `null` without one.

## Caching

`/api/contract/[id]`, `/api/contract/[id]/wasm`, `/api/contract/[id]/abi` and
`/api/ledger/[seq]` send `Cache-Control: public, max-age=6` and a weak `ETag`
built from the ledger sequences behind the data. Send it back in `If-None-Match`
to get `304 Not Modified` with no body while the data is unchanged. A `304` still
counts against the rate limit.

## Health

`GET /api/health` checks the Soroban RPC node, Horizon and the indexer's
Postgres database. It answers `200` when `status` is `ok` and `503` when it is
`degraded`, with the same body either way:

```json
{ "status": "ok", "components": { "rpc": "ok", "horizon": "ok", "db": "not_configured" } }
```

A component is `ok`, `down` (failed or took over 3 seconds) or, for `db` without
a `DATABASE_URL`, `not_configured`, which doesn't degrade the status. Results are
reused for 5 seconds, and the endpoint isn't rate-limited.

## Simulation

A successful `POST /api/contract/[id]/simulate` includes the fees (in stroops)
and the resources the call needs:

```json
{
  "success": true,
  "returnValue": "42",
  "resourceFeeStroops": "58000",
  "instructions": 1200000,
  "feeBreakdown": { "inclusionFee": "100", "resourceFee": "58000", "refundableFee": "12000" },
  "resources": { "instructions": 1200000, "readBytes": 0, "writeBytes": 116, "readEntries": 2, "writeEntries": 1 }
}
```

- `inclusionFee` is the network minimum; busy ledgers can require more.
- `resourceFee` includes `refundableFee`.
- `refundableFee` is estimated from the network's current fee rates, and is
  `null` when they can't be read.
- `readEntries` and `writeEntries` count the read-only and read-write footprint.

## WASM caching

`/api/contract/[id]/wasm` answers with
`Cache-Control: public, max-age=3600, immutable` and an `ETag` derived from the
ledger that uploaded the WASM and its hash. Send it back in `If-None-Match` to
get a `304`. A client that honours the TTL can see the old WASM for up to an
hour after a contract is upgraded.

## OpenAPI spec

`GET /api/openapi.json` describes every route, with request and response
schemas, as OpenAPI 3.1. Point Swagger UI or a client generator at it. The
source is `frontend/src/lib/openapi.ts`; `npm run openapi:validate` (also run in
CI) fails if it is invalid or misses a route.

## Request IDs

Every response carries an `X-Request-ID` header. Send your own (1-128 visible
ASCII characters) and it is echoed back; otherwise a UUID v4 is generated.
Server log lines written while handling the request are prefixed with
`[req:<id>]`, so quote the ID when reporting an error.

## Transaction events

`GET /api/tx/[hash]/events` returns a JSON array of events in emission order,
empty when the transaction failed or emitted none. Events come from the RPC node,
or the indexer once the transaction is outside the RPC retention window. When
neither has them it answers `410` with `EVENTS_UNAVAILABLE`.

```json
[
  {
    "id": "<hash>-0-0",
    "contractId": "C...",
    "type": "contract",
    "topic": ["transfer"],
    "value": "100",
    "txHash": "<hash>",
    "ledger": 4064026,
    "timestamp": "2026-11-30T12:00:00.000Z"
  }
]
```

## Contracts at a ledger

`GET /api/ledger/[seq]/contracts` lists the contracts deployed at or before the
ledger, newest first, 20 per page. Only deployments the indexer has seen are
included. Without an indexer it answers `503` with `INDEXER_NOT_CONFIGURED`.

```json
{ "contracts": [{ "contractId": "C...", "createdAt": "2026-11-30T12:00:00.000Z" }], "nextCursor": null }
```

## Contract ABI

`GET /api/contract/[id]/abi` returns the ABI parsed from the WASM's
`contractspecv0` section. `docs` is an empty string when the contract has none.
User-defined types appear in signatures by name; `/wasm?format=json` returns
their definitions.

```json
{
  "functions": [
    { "name": "get", "inputs": [{ "name": "id", "type": "U32" }], "outputs": ["Result<Note>"], "docs": "" }
  ],
  "events": [
    {
      "name": "NoteWritten",
      "prefixTopics": ["note_written"],
      "params": [{ "name": "id", "type": "U32", "location": "topic" }],
      "dataFormat": "map",
      "docs": ""
    }
  ],
  "errors": [{ "enum": "Error", "name": "NotFound", "code": 1, "docs": "" }]
}
```

A contract with no spec section, including any Stellar Asset Contract, answers
`404` with `NO_CONTRACT_SPEC`.

## Search

`GET /api/search?q=<term>` (at most 200 characters) always returns all four
categories:

```json
{
  "contracts": [],
  "transactions": [],
  "accounts": [],
  "ledgers": [{ "id": "4064026", "type": "ledger", "label": "Ledger 4064026" }]
}
```

A transaction hash, contract ID, account address or ledger sequence is looked up
directly, and an unknown one returns empty arrays. Any other term searches
indexed event topics and values, filling `contracts` and `transactions`; without
an indexer those searches return nothing.

## Errors

Every `4xx` and `5xx` response has this body. `details` is optional.

```json
{ "error": { "code": "LEDGER_NOT_FOUND", "message": "Ledger not found" } }
```

Match on `code`; the wording of `message` may change.

| Code                      | Status | Meaning                                                        |
| ------------------------- | ------ | -------------------------------------------------------------- |
| `MISSING_PARAMETER`       | 400    | A required query parameter or body field is absent.            |
| `INVALID_PARAMETER`       | 400    | A parameter has an unacceptable value.                         |
| `INVALID_LEDGER_SEQUENCE` | 400    | The ledger sequence is not a 32-bit unsigned integer.          |
| `INVALID_CURSOR`          | 400    | The pagination cursor is malformed.                            |
| `INVALID_RANGE`           | 400    | The ledger or time range is invalid, or both were supplied.    |
| `INVALID_SORT`            | 400    | Unknown sort field or direction.                               |
| `INVALID_JSON`            | 400    | The request body is not valid JSON.                            |
| `INVALID_ARGUMENTS`       | 400    | Simulation arguments don't fit the function.                   |
| `INVALID_STORAGE_KEY`     | 400    | The storage key can't be encoded as the requested kind.        |
| `NOT_A_WASM_CONTRACT`     | 400    | `/wasm` was asked about a Stellar Asset Contract.              |
| `NOT_FOUND`               | 404    | No such API endpoint.                                          |
| `ACCOUNT_NOT_FOUND`       | 404    | The account doesn't exist.                                     |
| `CONTRACT_NOT_FOUND`      | 404    | The contract doesn't exist or couldn't be read.                |
| `NO_CONTRACT_SPEC`        | 404    | The contract has no spec section.                              |
| `TRANSACTION_NOT_FOUND`   | 404    | The transaction couldn't be fetched.                           |
| `LEDGER_NOT_FOUND`        | 404    | The ledger couldn't be fetched.                                |
| `STORAGE_ENTRY_NOT_FOUND` | 404    | No storage entry exists for that key.                          |
| `METHOD_NOT_ALLOWED`      | 405    | The endpoint doesn't support that method; see `Allow`.         |
| `EVENTS_UNAVAILABLE`      | 410    | Neither the RPC node nor the indexer has the transaction's events. |
| `PAYLOAD_TOO_LARGE`       | 413    | The request body is over the size limit.                       |
| `RATE_LIMITED`            | 429    | Over the rate limit; `details.retryAfter` is in seconds.       |
| `INTERNAL_ERROR`          | 500    | Unexpected server failure.                                     |
| `INDEXER_NOT_CONFIGURED`  | 501, 503 | The endpoint needs the indexer.                              |
| `INDEXER_NOT_CONFIGURED`  | 501, 503 | The endpoint needs the indexer (`503` from account contracts). |
| `RPC_UNREACHABLE`         | 502    | The Soroban RPC node couldn't be reached.                      |
| `UPSTREAM_ERROR`          | 502    | Horizon or the RPC node failed to answer the request.          |

## Compression

API responses over 1 KB are compressed with Brotli or gzip according to
`Accept-Encoding`. Check with:

```sh
curl --compressed -D - -o /dev/null http://localhost:3000/api/tx/<hash>
```

## Rate limiting

Every `/api/*` route except `/api/health` is rate-limited **per client** with a
fixed-window counter.
Each route keeps its own counter, so exhausting the limit on one route does not
block the others. Counters live in memory, one set per process.

### Limits per endpoint group

| Endpoint group                                   | Scope (counter key)        | Limit      |
| ------------------------------------------------ | -------------------------- | ---------- |
| `/api/ledger/[seq]`                              | `ledger`                   | 30 / min   |
| `/api/tx/[hash]`                                 | `tx`                       | 30 / min   |
| `/api/contract/[id]`                             | `contract-info`            | 30 / min   |
| `/api/contract/[id]/storage`                     | `contract-storage`         | 30 / min   |
| `/api/contract/[id]/storage/full`                | `contract-storage-full`    | 30 / min   |
| `/api/contract/[id]/storage/keys`                | `contract-storage-keys`    | 30 / min   |
| `/api/contract/[id]/invocations`                 | `contract-invocations`     | 30 / min   |
| `/api/contract/[id]/events`                      | `contract-events`          | 30 / min   |
| `/api/contract/[id]/wasm`                        | `contract-wasm`            | 30 / min   |
| `/api/contract/[id]/simulate`                    | `contract-simulate`        | **5 / min**  |
| `/api/contract/[id]/abi`                         | `contract-abi`             | 30 / min   |
| `/api/account/[id]/contracts`                    | `account-contracts`        | 30 / min   |
| `/api/search`                                    | `search`                   | 30 / min   |
| `/api/stats/network`                             | `network-stats`            | 30 / min   |
| `/api/tx/[hash]/events`                          | `tx-events`                | 30 / min   |
| `/api/ledger/[seq]/contracts`                    | `ledger-contracts`         | 30 / min   |
| `/api/openapi.json`                              | `openapi`                  | 30 / min   |

The window is 60 seconds for every scope.

### How a client is identified

Prism takes the **first (leftmost) entry of the `X-Forwarded-For` header** as
the client address, and nothing else. A request with no `X-Forwarded-For` header
is counted as the shared client `unknown` (or `direct` when `TRUST_PROXY` is
unset), so every such request shares one counter. Deploy behind a reverse proxy
that overwrites `X-Forwarded-For` with the real client address; see the
[README rate-limit section](../README.md#rate-limits-and-reverse-proxies).

### Response headers

When a request is over the limit the API responds with HTTP `429` and a
`Retry-After` header giving the number of seconds until the window resets:

```http
HTTP/1.1 429 Too Many Requests
Content-Type: application/json
Retry-After: 42

{ "error": { "code": "RATE_LIMITED", "message": "Rate limit exceeded. Try again shortly.", "details": { "retryAfter": 42 } } }
```

`Retry-After` is always an integer number of **seconds** (for example `42`). It
is only present on `429` responses.

### Recommended retry strategy

Honour `Retry-After` when it is present; otherwise fall back to exponential
back-off with jitter. Do not retry a `429` immediately in a tight loop — that
keeps the counter saturated and prolongs the block.

```text
function requestWithBackoff(method, path, body):
    attempt = 0
    base = 1            # seconds
    cap  = 60           # seconds
    loop:
        res = httpRequest(method, path, body)

        if res.status != 429:
            return res

        # Prefer the server's hint; otherwise exponential back-off with jitter.
        if res has header "Retry-After":
            delay = parseSeconds(res.header["Retry-After"])
        else:
            delay = min(cap, base * 2 ** attempt)
            delay = delay + random(0, delay * 0.5)   # full-ish jitter

        sleep(delay)
        attempt = attempt + 1
```

Notes:

- `Retry-After` (seconds) is authoritative when present — use it verbatim.
- Cap the delay (for example at 60 s) and cap the number of attempts so a
  persistently failing dependency does not retry forever.
- Add jitter so that many clients that were blocked together do not retry in
  lockstep and re-saturate the window.
- A `429` is not an error in the request — it is a signal to wait. A `5xx` is a
  genuine server/RPC problem and should be surfaced to the caller.