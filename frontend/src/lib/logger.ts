import { headers } from "next/headers";
import { REQUEST_ID_HEADER } from "./request-id";

/** The ID middleware gave the request being served, if there is one. */
function currentRequestId(): string | null {
  try {
    return headers().get(REQUEST_ID_HEADER);
  } catch {
    // Not serving a request (startup, background work, tests).
    return null;
  }
}

function write(level: "warn" | "error", message: string, ...details: unknown[]) {
  console[level](`[req:${currentRequestId() ?? "-"}] ${message}`, ...details);
}

/** Server-side logging. Every line is prefixed with the request ID. */
export const logger = {
  warn: (message: string, ...details: unknown[]) => write("warn", message, ...details),
  error: (message: string, ...details: unknown[]) => write("error", message, ...details),
};
