# Changelog

All notable changes to StellarGrapher are documented here.

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Unreleased changes live on `main` until a tagged release is cut.

---

## [Unreleased]

### Changed
- `/api/contract/[id]/simulate` is limited to 5 requests per minute, down from 10 (#58)
- **Breaking:** `/api/contract/[id]/wasm` returns the raw `application/wasm` bytecode; the former JSON moved to `?format=json` (#41)
- **Breaking:** `/api/account/[id]/contracts` items are now `{ contractId, deployedAtLedger, deployedAt }`, and the route answers 503 without an indexer and 404 for an unknown account (#42)
- `/api/contract/[id]/events` returns 25 events per page by default, down from 50 (#44)
- **Breaking:** every API error is now `{ error: { code, message, details? } }`; the former top-level `error` string, `code`, `rpcUrl` and `docsUrl` fields moved into it (#51)
- `/api/contract/[id]/simulate` is limited to 5 requests per minute, down from 10 (#58)

### Added
- `/api/health` reports RPC, Horizon and Postgres status for load balancers and monitoring (#57)
- Simulation results include a `feeBreakdown` and the `resources` used (#59)
- `/api/contract/[id]/wasm` is cacheable for an hour and supports `ETag` revalidation (#60)
- `/api/stats/network` reports TPS, average ledger close time, active contract count and the latest ledger (#43)
- Event and invocation APIs filter by ledger or time range (#45)
- Contract, WASM, ABI and ledger APIs send ETag and Cache-Control headers and answer 304 (#46)
- `/api/contract/[id]/storage/keys` pages through a contract's storage keys (#47)
- API responses send a strict Content-Security-Policy, documented in the self-hosting guide (#48)
- `/api/health` reports RPC, Horizon and Postgres status for load balancers and monitoring (#57)
- Simulation results include a `feeBreakdown` and the `resources` used (#59)
- `/api/contract/[id]/wasm` is cacheable for an hour and supports `ETag` revalidation (#60)
- Every response carries an `X-Request-ID` header, echoed from the client when sent, and server log lines are prefixed with it (#53)
- `/api/tx/[hash]/events` returns the contract events a transaction emitted (#54)
- `/api/ledger/[seq]/contracts` lists the contracts existing at a ledger, paginated; requires the indexer (#55)
- OpenAPI 3.1 spec served at `/api/openapi.json` and validated in CI (#56)
- The explorer transaction list scrolls infinitely through history and filters by Soroban operation type, a network stats page charts recent transaction fees, and contract invocations can be copied as cURL (#25, #26, #27, #28)
- `/api/contract/[id]/abi` returns the parsed contract spec (#52)
- `/api/search` returns categorised hits across contracts, transactions, accounts and ledgers (#50)
- API responses over 1 KB are compressed with Brotli or gzip (#49)
- Contract views fit 375 px screens, the invoke tool validates arguments inline, contract pages chart WASM section sizes, and contract lists show TTL status badges (#29, #30, #31, #32)
- Event log topic filter, a "Recently Viewed" list on the explorer dashboard, and print/PDF export of contract snapshots (#37, #39, #40)
- Empty-state cards, categorised search suggestions, Soroban term tooltips, and the account sequence number with a copy button (issues #33, #34, #35, #36)
- Contract pages and APIs gain TTL details, CSV exports, bookmarks, sortable history APIs, invocation argument decoding, keyboard shortcuts, and safer XDR navigation (PRs #172, #171, #158, #157, #156, #155, #154)
- Indexer improvements add contract filtering, batching/checkpointed backfills, token and storage-change indexing, retention, failover, and query/pool diagnostics (PRs #168, #167, #165, #164, #162, #160)
- Local-network setup, HSTS, and contract-contribution documentation are expanded (PRs #177, #176, #175)
- Env-var validation, metrics exposure, and pluggable rate limiter in the indexer (PR #185)
- Postgres pool size configurable from environment (PR #183)
- Indexer decoder fixtures from real Testnet data (PR #182)
- Item counts in contract page section headers (PR #181, #179)
- RPC event lookup failures reported separately from empty results (PR #184)

### Fixed
- API security: validate `contractId` and `txHash` route parameters with strict StrKey/hex regexes before RPC or database queries (#121)
- The navbar highlights the active route (#38); copy buttons, the explorer page, and the empty storage view no longer reference missing names
- Account, storage, and explorer views: missing or mismatched imports, a broken copy button label, and a duplicated storage lookup form
- Contract page section-item count display (PR #179)
- XDR decoder: split partial-decode from spec fuzz, improved error paths (PR #172)
- API hardening: Horizon error propagation, pagination fixes (PR #174)
- Indexer reliability: exponential backoff, v3 events, `/healthz`, graceful shutdown (PR #175)

---

## [0.3.0] — 2026-10

### Added
- Auth relay service and execStellarCli integration (PR #185)
- Soroban v3 event support in the indexer (PR #175)

### Fixed
- Issues #17, #22, #25 — stale docs and minor contract page regressions (PR #176)
- Issues #27, #30, #33 — indexer reliability and XDR edge cases (PR #170)
- Issues #31, #34, #35, #44 — Horizon error handling and API hardening (PR #171)

---

## [0.2.0] — 2026-09

### Added
- Contract explorer with event log and storage views
- Indexer: Prisma-backed persistence, rate limiter, decoder

### Fixed
- Issues #9, #14, #15, #79 — section item counts, layout regressions (PR #179)

---

## [0.1.0] — 2026-08

### Added
- Initial monorepo: `frontend/` (Next.js), `indexer/` (TypeScript + Prisma), `contracts/` (Rust/Soroban)
- Docker Compose development environment
- CI pipeline (lint, typecheck, test, build)
- Basic Stellar Testnet event indexing

[Unreleased]: https://github.com/StellarGrapher/StellarGrapher/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/StellarGrapher/StellarGrapher/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/StellarGrapher/StellarGrapher/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/StellarGrapher/StellarGrapher/releases/tag/v0.1.0
