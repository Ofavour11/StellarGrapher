/** First-page sizes for a contract's recent lists. A list that fills its page is capped. */
export const INVOCATION_PAGE_SIZE = 20;
export const EVENT_PAGE_SIZE = 50;
/** Default `limit` of /api/contract/[id]/events; the explorer UI asks for EVENT_PAGE_SIZE. */
export const EVENT_API_DEFAULT_LIMIT = 25;
export const STORAGE_KEY_PAGE_SIZE = 50;
export const TOKEN_TRANSFER_PAGE_SIZE = 50;
/** First-page size for an account's deployed-contract list. */
export const ACCOUNT_CONTRACT_PAGE_SIZE = 20;
/** First-page size for the contracts existing at a ledger. */
export const LEDGER_CONTRACT_PAGE_SIZE = 20;
