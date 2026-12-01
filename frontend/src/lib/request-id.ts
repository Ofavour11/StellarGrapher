// Imported by middleware, so this must stay edge-runtime safe.

export const REQUEST_ID_HEADER = "x-request-id";

/** Visible ASCII of a sane length: safe to echo into a header and a log line. */
const CLIENT_ID_REGEX = /^[\x21-\x7e]{1,128}$/;

/** The client's request ID when it sent a usable one, otherwise a new UUID v4. */
export function resolveRequestId(incoming: string | null): string {
  return incoming && CLIENT_ID_REGEX.test(incoming) ? incoming : crypto.randomUUID();
}
