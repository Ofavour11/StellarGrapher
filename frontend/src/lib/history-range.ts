/**
 * Optional bounds on a contract's history, by ledger sequence or by close time.
 * Both ends are inclusive and either may be left open.
 */
export interface HistoryRange {
  ledgerFrom?: number;
  ledgerTo?: number;
  /** ISO 8601, normalised to UTC. */
  startTime?: string;
  /** ISO 8601, normalised to UTC. */
  endTime?: string;
}

const MAX_LEDGER = 4_294_967_295;
/** Postgres stores ledgers as int4, so bounds above this are clamped before querying. */
export const MAX_INDEXED_LEDGER = 2_147_483_647;

/** A date (midnight UTC), or a date and time with an explicit offset. */
const ISO_8601 =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

function parseTime(raw: string): string | null {
  const match = ISO_8601.exec(raw);
  if (!match) return null;
  // Date rolls an impossible day (30 February) into the next month, so check it.
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

/**
 * Read `ledgerFrom`/`ledgerTo` or `startTime`/`endTime` from a request URL.
 * `range` is undefined when none were given; `error` describes an invalid one.
 */
export function parseHistoryRange(url: URL): { range?: HistoryRange; error?: string } {
  const params = url.searchParams;
  const hasLedger = params.has("ledgerFrom") || params.has("ledgerTo");
  const hasTime = params.has("startTime") || params.has("endTime");
  if (!hasLedger && !hasTime) return {};
  if (hasLedger && hasTime) {
    return {
      error:
        "Supply either a ledger range (ledgerFrom, ledgerTo) or a time range (startTime, endTime), not both",
    };
  }

  const range: HistoryRange = {};
  for (const name of ["ledgerFrom", "ledgerTo"] as const) {
    const raw = params.get(name);
    if (raw === null) continue;
    if (!/^\d+$/.test(raw) || Number(raw) > MAX_LEDGER) {
      return { error: `${name} must be a ledger sequence between 0 and ${MAX_LEDGER}` };
    }
    range[name] = Number(raw);
  }
  for (const name of ["startTime", "endTime"] as const) {
    const raw = params.get(name);
    if (raw === null) continue;
    const time = parseTime(raw);
    if (!time) {
      return {
        error: `${name} must be an ISO 8601 date or date-time with an offset, e.g. 2026-01-31T12:00:00Z`,
      };
    }
    range[name] = time;
  }

  if (range.ledgerFrom !== undefined && range.ledgerTo !== undefined && range.ledgerFrom > range.ledgerTo) {
    return { error: "ledgerFrom must not be greater than ledgerTo" };
  }
  if (range.startTime && range.endTime && Date.parse(range.startTime) > Date.parse(range.endTime)) {
    return { error: "startTime must not be later than endTime" };
  }
  return { range };
}

/** Whether a close time falls inside the range's time bounds. */
export function isWithinTimeRange(timestamp: string, { startTime, endTime }: HistoryRange): boolean {
  const time = Date.parse(timestamp);
  if (startTime && time < Date.parse(startTime)) return false;
  return !endTime || time <= Date.parse(endTime);
}
