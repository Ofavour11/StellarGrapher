/**
 * The OpenAPI 3.1 description of every /api/* route, served at
 * /api/openapi.json. openapi.test.ts validates it and fails when a route or
 * method is missing, so add new endpoints here.
 */

type Schema = Record<string, unknown>;

const string: Schema = { type: "string" };
const integer: Schema = { type: "integer" };
const number: Schema = { type: "number" };
const boolean: Schema = { type: "boolean" };
const dateTime: Schema = { type: "string", format: "date-time" };
const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });
const array = (items: Schema): Schema => ({ type: "array", items });
const nullable = (schema: Schema): Schema =>
  typeof schema.type === "string"
    ? { ...schema, type: [schema.type, "null"] }
    : { anyOf: [schema, { type: "null" }] };
const oneOfStrings = (...values: string[]): Schema => ({ type: "string", enum: values });
/** An object whose properties are all required unless listed in `optional`. */
const object = (properties: Record<string, Schema>, optional: string[] = []): Schema => ({
  type: "object",
  properties,
  required: Object.keys(properties).filter((key) => !optional.includes(key)),
});
const nextCursor: Schema = {
  ...nullable(string),
  description: "Pass back as `cursor` for the next page; null on the last page.",
};

const requestIdHeader = { "X-Request-ID": { $ref: "#/components/headers/RequestId" } };

function jsonResponse(description: string, schema: Schema) {
  return { description, headers: requestIdHeader, content: { "application/json": { schema } } };
}

function pathParam(name: string, description: string, schema: Schema = string) {
  return { name, in: "path", required: true, description, schema };
}

function queryParam(name: string, description: string, schema: Schema = string, required = false) {
  return { name, in: "query", required, description, schema };
}

const contractId = pathParam("id", "Contract ID: a `C...` StrKey or 64 hex characters.");
const txHash = pathParam("hash", "Transaction hash.", { type: "string", pattern: "^[0-9a-fA-F]{64}$" });
const ledgerSeq = pathParam("seq", "Ledger sequence number.", {
  type: "integer",
  minimum: 0,
  maximum: 4294967295,
});
const pageParams = (defaultLimit: number) => [
  queryParam("limit", "Rows per page. Out-of-range values are clamped.", {
    type: "integer",
    minimum: 1,
    maximum: 100,
    default: defaultLimit,
  }),
  queryParam("cursor", "`nextCursor` from the previous page."),
];
const sortParams = (...fields: string[]) => [
  queryParam("sort", "Sorts the rows within the returned page.", oneOfStrings(...fields)),
  queryParam("dir", "Sort direction; requires `sort`.", { ...oneOfStrings("asc", "desc"), default: "desc" }),
  queryParam("format", "`csv` downloads the page as CSV; `sort` is then ignored.", oneOfStrings("csv")),
];

interface Operation {
  operationId: string;
  tag: string;
  summary: string;
  description?: string;
  parameters?: object[];
  requestBody?: object;
  ok: Schema;
  /** Extra media types of the 200 response. */
  alsoReturns?: Record<string, { schema: Schema }>;
  /** Error statuses beyond the 429 and 500 every route can answer with. */
  errors?: Record<number, string>;
  /** Statuses whose body may be the older `{ "error": "message" }` shape. */
  legacy?: number[];
}

function operation(op: Operation) {
  const errors: Record<number, string> = {
    ...op.errors,
    429: "`RATE_LIMITED`",
    500: "`INTERNAL_ERROR`",
  };
  const ok = jsonResponse("Success", op.ok);
  const responses: Record<string, object> = {
    200: { ...ok, content: { ...ok.content, ...op.alsoReturns } },
  };
  for (const [status, description] of Object.entries(errors)) {
    const legacy = op.legacy?.includes(Number(status));
    responses[status] = jsonResponse(
      description,
      legacy ? { anyOf: [ref("Error"), ref("LegacyError")] } : ref("Error")
    );
  }
  return {
    operationId: op.operationId,
    tags: [op.tag],
    summary: op.summary,
    ...(op.description ? { description: op.description } : {}),
    parameters: [{ $ref: "#/components/parameters/RequestId" }, ...(op.parameters ?? [])],
    ...(op.requestBody ? { requestBody: op.requestBody } : {}),
    responses,
  };
}

const get = (op: Operation) => ({ get: operation(op) });
const badId = "Invalid contract ID format";
const csv = { "text/csv": { schema: string } };

const paths = {
  "/api/ledger/{seq}": get({
    operationId: "getLedger",
    tag: "Ledgers",
    summary: "A single ledger",
    parameters: [ledgerSeq],
    ok: ref("Ledger"),
    errors: { 400: "`INVALID_LEDGER_SEQUENCE`", 404: "`LEDGER_NOT_FOUND`" },
  }),
  "/api/ledger/{seq}/contracts": get({
    operationId: "listLedgerContracts",
    tag: "Ledgers",
    summary: "Contracts existing at a ledger",
    description:
      "Contracts deployed at or before the ledger, newest first. Requires the indexer, and only covers deployments it has indexed.",
    parameters: [ledgerSeq, ...pageParams(20)],
    ok: object({
      contracts: array(object({ contractId: string, createdAt: dateTime })),
      nextCursor,
    }),
    errors: {
      400: "`INVALID_LEDGER_SEQUENCE` or `INVALID_CURSOR`",
      503: "`INDEXER_NOT_CONFIGURED`",
    },
  }),
  "/api/tx/{hash}": get({
    operationId: "getTransaction",
    tag: "Transactions",
    summary: "A single transaction",
    parameters: [txHash],
    ok: ref("TransactionDetail"),
    errors: { 400: "Invalid transaction hash format", 404: "`TRANSACTION_NOT_FOUND`" },
    legacy: [400],
  }),
  "/api/tx/{hash}/events": get({
    operationId: "getTransactionEvents",
    tag: "Transactions",
    summary: "Contract events emitted by a transaction",
    description:
      "In emission order. Empty for failed transactions and those that emitted no events. Read from the RPC node, or the indexer once outside the RPC retention window.",
    parameters: [txHash],
    ok: array(ref("ContractEvent")),
    errors: {
      400: "`INVALID_PARAMETER`",
      404: "`TRANSACTION_NOT_FOUND`",
      410: "`EVENTS_UNAVAILABLE`: neither the RPC node nor the indexer has the events",
      502: "`RPC_UNREACHABLE` or `UPSTREAM_ERROR`",
    },
  }),
  "/api/transactions": get({
    operationId: "listTransactions",
    tag: "Transactions",
    summary: "Recent transactions, newest first",
    parameters: [queryParam("cursor", "`nextCursor` from the previous page.", { type: "string", pattern: "^\\d{1,20}$" })],
    ok: object({
      items: array(
        object({
          hash: string,
          status: oneOfStrings("success", "failed"),
          ledger: integer,
          operationTypes: array(
            oneOfStrings(
              "invokeHostFunction",
              "uploadContractWasm",
              "createContract",
              "extendFootprintTtl",
              "restoreFootprint"
            )
          ),
        })
      ),
      nextCursor,
    }),
    errors: { 400: "Invalid cursor", 502: "Horizon could not load transactions" },
    legacy: [400, 502],
  }),
  "/api/fees": get({
    operationId: "getRecentFees",
    tag: "Network",
    summary: "Fees charged to the latest transactions, in stroops",
    ok: object({
      fees: array(number),
      firstLedger: nullable(integer),
      latestLedger: nullable(integer),
    }),
    errors: { 502: "Horizon could not load recent fees" },
    legacy: [502],
  }),
  "/api/contract/{id}": get({
    operationId: "getContract",
    tag: "Contracts",
    summary: "Contract metadata",
    parameters: [contractId],
    ok: ref("Contract"),
    errors: { 400: badId, 404: "`CONTRACT_NOT_FOUND`", 502: "`RPC_UNREACHABLE`" },
    legacy: [400],
  }),
  "/api/contract/{id}/abi": get({
    operationId: "getContractAbi",
    tag: "Contracts",
    summary: "Functions, events and errors from the contract spec",
    parameters: [contractId],
    ok: ref("ContractAbi"),
    errors: {
      404: "`CONTRACT_NOT_FOUND` or `NO_CONTRACT_SPEC`",
      502: "`RPC_UNREACHABLE` or `UPSTREAM_ERROR`",
    },
  }),
  "/api/contract/{id}/wasm": get({
    operationId: "getContractWasm",
    tag: "Contracts",
    summary: "WASM size and parsed spec",
    parameters: [contractId],
    ok: ref("ContractWasm"),
    errors: {
      400: "`NOT_A_WASM_CONTRACT`, or invalid contract ID format",
      404: "`CONTRACT_NOT_FOUND`",
      502: "`UPSTREAM_ERROR`",
    },
    legacy: [400],
  }),
  "/api/contract/{id}/events": get({
    operationId: "listContractEvents",
    tag: "Contracts",
    summary: "Events a contract emitted, newest first",
    parameters: [contractId, ...pageParams(50), ...sortParams("ledger", "timestamp", "topic")],
    ok: object({ events: array(ref("ContractEvent")), nextCursor, error: { type: "null" } }),
    alsoReturns: csv,
    errors: {
      400: "`INVALID_CURSOR`, `INVALID_SORT`, or invalid contract ID format",
      502: "`UPSTREAM_ERROR`",
    },
    legacy: [400],
  }),
  "/api/contract/{id}/invocations": get({
    operationId: "listContractInvocations",
    tag: "Contracts",
    summary: "A contract's invocation history, newest first",
    parameters: [contractId, ...pageParams(20), ...sortParams("ledger", "timestamp", "function")],
    ok: object({ invocations: array(ref("Invocation")), nextCursor }),
    alsoReturns: csv,
    errors: { 400: "`INVALID_CURSOR`, `INVALID_SORT`, or invalid contract ID format" },
    legacy: [400],
  }),
  "/api/contract/{id}/storage": get({
    operationId: "getContractStorageEntry",
    tag: "Contracts",
    summary: "Look up one storage entry by key",
    parameters: [
      contractId,
      queryParam("key", "Key value.", string, true),
      queryParam("kind", "How to encode `key`.", oneOfStrings("symbol", "string", "u32", "address"), true),
      queryParam("durability", "Storage durability.", {
        ...oneOfStrings("persistent", "temporary"),
        default: "persistent",
      }),
    ],
    ok: ref("StorageEntry"),
    errors: {
      400: "`MISSING_PARAMETER`, `INVALID_PARAMETER`, `INVALID_STORAGE_KEY`, or invalid contract ID format",
      404: "`STORAGE_ENTRY_NOT_FOUND`",
    },
    legacy: [400],
  }),
  "/api/contract/{id}/storage/full": get({
    operationId: "listContractStorage",
    tag: "Contracts",
    summary: "Every indexed storage entry (requires the indexer)",
    parameters: [contractId],
    ok: object({ entries: array(ref("StorageEntry")) }),
    errors: { 400: badId, 501: "`INDEXER_NOT_CONFIGURED`" },
    legacy: [400],
  }),
  "/api/contract/{id}/simulate": {
    post: operation({
      operationId: "simulateContract",
      tag: "Contracts",
      summary: "Dry-run a contract function",
      parameters: [contractId],
      requestBody: {
        required: true,
        content: { "application/json": { schema: ref("SimulateRequest") } },
      },
      ok: ref("SimulationResult"),
      errors: {
        400: "`INVALID_JSON`, `MISSING_PARAMETER`, `INVALID_PARAMETER`, `INVALID_ARGUMENTS`, or invalid contract ID format",
        413: "`PAYLOAD_TOO_LARGE`",
      },
      legacy: [400],
    }),
  },
  "/api/contracts/ttl": get({
    operationId: "getContractTtls",
    tag: "Contracts",
    summary: "Remaining TTL for several contracts",
    parameters: [queryParam("ids", "Comma-separated contract IDs, at most 200.")],
    ok: object({
      ttls: {
        type: "object",
        description: "Remaining ledgers by contract ID; unknown contracts are omitted.",
        additionalProperties: integer,
      },
    }),
    errors: { 400: "Too many contract IDs" },
    legacy: [400],
  }),
  "/api/account/{id}/contracts": get({
    operationId: "listAccountContracts",
    tag: "Accounts",
    summary: "Contracts an account deployed",
    description: "Newest first. Empty when no indexer is configured.",
    parameters: [pathParam("id", "Account `G...` address."), ...pageParams(20)],
    ok: object({ contracts: array(ref("AccountContract")), nextCursor }),
    errors: { 400: "`INVALID_CURSOR`" },
  }),
  "/api/search": get({
    operationId: "search",
    tag: "Search",
    summary: "Categorised search hits",
    parameters: [queryParam("q", "Search term.", { type: "string", maxLength: 200 }, true)],
    ok: object({
      contracts: array(ref("SearchHit")),
      transactions: array(ref("SearchHit")),
      accounts: array(ref("SearchHit")),
      ledgers: array(ref("SearchHit")),
    }),
    errors: {
      400: "`MISSING_PARAMETER` or `INVALID_PARAMETER`",
      502: "`RPC_UNREACHABLE` or `UPSTREAM_ERROR`",
    },
  }),
  "/api/openapi.json": get({
    operationId: "getOpenApiSpec",
    tag: "Meta",
    summary: "This document",
    ok: { type: "object" },
  }),
};

const params = array(object({ name: string, type: string }));
const eventParams = array(
  object({ name: string, type: string, location: oneOfStrings("topic", "data") })
);
const dataFormat = oneOfStrings("map", "vec", "single-value");

const transactionProperties = {
  hash: string,
  ledger: integer,
  createdAt: dateTime,
  sourceAccount: string,
  fee: number,
  operationCount: integer,
  successful: boolean,
  memo: string,
  envelopeXdr: string,
  resultXdr: string,
};

const schemas: Record<string, Schema> = {
  Error: object({
    error: object(
      { code: string, message: string, details: { type: "object" } },
      ["details"]
    ),
  }),
  LegacyError: object({ error: string }),
  Ledger: object({
    sequence: integer,
    hash: string,
    closedAt: dateTime,
    transactionCount: integer,
    operationCount: integer,
    baseFee: integer,
    successfulTransactionCount: integer,
    failedTransactionCount: integer,
  }),
  TransactionDetail: object(
    {
      ...transactionProperties,
      invocation: nullable(object({ contractId: string, functionName: string, args: array(string) })),
      resources: nullable(
        object({
          instructions: integer,
          readBytes: integer,
          writeBytes: integer,
          resourceFeeStroops: string,
        })
      ),
      returnValue: nullable(string),
    },
    ["memo"]
  ),
  ContractEvent: object(
    {
      id: string,
      contractId: string,
      type: string,
      topic: array(string),
      value: string,
      deployer: nullable(string),
      salt: nullable(string),
      wasmHash: nullable(string),
      txHash: string,
      ledger: integer,
      timestamp: dateTime,
    },
    ["deployer", "salt", "wasmHash"]
  ),
  StorageEntry: object({
    key: string,
    value: string,
    durability: oneOfStrings("persistent", "temporary", "instance"),
  }),
  Contract: object(
    {
      executable: oneOfStrings("wasm", "stellar_asset"),
      wasmHash: string,
      liveUntilLedgerSeq: integer,
      ttl: integer,
      lastModifiedLedgerSeq: integer,
      instanceStorage: array(ref("StorageEntry")),
      assetDetails: object({ name: string, symbol: string, decimals: integer }, [
        "name",
        "symbol",
        "decimals",
      ]),
      creator: string,
      deploymentLedger: integer,
      historyGaps: array(
        object({ fromLedger: integer, toLedger: integer, reason: string, createdAt: dateTime })
      ),
      wasmSize: nullable(integer),
      resourceLimits: nullable(
        object({
          cpuInsns: nullable(number),
          memBytes: nullable(number),
          ledgerReadBytes: nullable(number),
          ledgerWriteBytes: nullable(number),
          ledgerReadEntries: nullable(number),
          ledgerWriteEntries: nullable(number),
        })
      ),
      expirationLedger: nullable(integer),
    },
    [
      "wasmHash",
      "liveUntilLedgerSeq",
      "ttl",
      "lastModifiedLedgerSeq",
      "assetDetails",
      "creator",
      "deploymentLedger",
    ]
  ),
  ContractAbi: object({
    functions: array(object({ name: string, inputs: params, outputs: array(string), docs: string })),
    events: array(
      object({
        name: string,
        prefixTopics: array(string),
        params: eventParams,
        dataFormat,
        docs: string,
      })
    ),
    errors: array(object({ enum: string, name: string, code: integer, docs: string })),
  }),
  ContractWasm: object(
    {
      size: integer,
      hasSpec: boolean,
      sections: nullable(
        array(
          object({
            kind: oneOfStrings("code", "data", "custom", "other"),
            name: string,
            size: integer,
          })
        )
      ),
      functions: array(
        object({ name: string, inputs: params, outputs: array(string), doc: string }, ["doc"])
      ),
      events: array(
        object(
          {
            name: string,
            prefixTopics: array(string),
            params: eventParams,
            dataFormat,
            doc: string,
          },
          ["doc"]
        )
      ),
      types: array(ref("ContractType")),
    },
    ["hasSpec", "sections"]
  ),
  ContractType: {
    ...object(
      {
        kind: oneOfStrings("struct", "union", "enum", "error"),
        name: string,
        doc: string,
        fields: params,
        cases: array({ type: "object" }),
      },
      ["doc", "fields", "cases"]
    ),
    description: "Structs have `fields`; unions, enums and error enums have `cases`.",
  },
  Invocation: object(
    {
      txHash: string,
      ledger: integer,
      timestamp: dateTime,
      functionName: string,
      args: array(string),
      successful: boolean,
      decodedArgs: array(
        object({ type: string, value: {}, raw: string, decoded: boolean })
      ),
    },
    ["functionName", "args"]
  ),
  SimulateRequest: object(
    {
      functionName: string,
      args: array(object({ value: string, type: string })),
      types: array(ref("ContractType")),
    },
    ["args", "types"]
  ),
  SimulationResult: object(
    {
      success: boolean,
      returnValue: string,
      error: string,
      resourceFeeStroops: string,
      instructions: integer,
      gas: object({
        cpuInstructions: number,
        memoryBytes: number,
        ledgerReads: integer,
        ledgerWrites: integer,
        fee: string,
      }),
    },
    ["returnValue", "error", "resourceFeeStroops", "instructions", "gas"]
  ),
  AccountContract: object({
    contractId: string,
    creator: string,
    deployerAccountId: nullable(string),
    deploymentLedger: integer,
    deploymentTxHash: string,
    createdAt: dateTime,
  }),
  SearchHit: object({
    id: string,
    type: oneOfStrings("contract", "transaction", "account", "ledger"),
    label: string,
  }),
};

export const openApiSpec = {
  openapi: "3.1.0",
  info: {
    title: "Prism API",
    version: "0.1.0",
    description:
      "The read-only JSON API of the Prism explorer. Every response carries an `X-Request-ID` header.",
    license: { name: "MIT", identifier: "MIT" },
  },
  servers: [{ url: "/" }],
  paths,
  components: {
    parameters: {
      RequestId: {
        name: "X-Request-ID",
        in: "header",
        required: false,
        description:
          "Echoed back on the response when it is 1-128 visible ASCII characters; otherwise a UUID v4 is generated.",
        schema: string,
      },
    },
    headers: {
      RequestId: {
        description: "ID of this request, also printed on the server log lines it produced.",
        schema: string,
      },
    },
    schemas,
  },
};
