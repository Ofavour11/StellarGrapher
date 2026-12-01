"use client";

import { useEffect, useState } from "react";
import EventLog from "./EventLog";
import SectionHeader from "./SectionHeader";
import EmptyState from "./EmptyState";
import { filterEventsByTopic } from "@/lib/event-filter";
import type { ContractEvent, ContractEventSpec } from "@/types";
import { apiErrorMessage } from "@/lib/api-error-message";

interface Props {
  contractId: string;
  initialEvents: ContractEvent[];
  initialNextCursor: string | null;
  /** Set when the initial server-side lookup failed; distinct from an empty result. */
  initialError?: string | null;
  /** Page size the list is fetched with, used to tell when the RPC fallback is capped. */
  limit: number;
  /** True when no indexer is configured, so the events come from the RPC node. */
  rpcFallback: boolean;
  /** Event declarations from the contract spec, used to name and label events. */
  specs?: ContractEventSpec[];
  title: string;
  intervalMs?: number;
  stickyHeader?: boolean;
  exportCsv?: boolean;
}

export default function LiveEventLog({
  contractId,
  initialEvents,
  initialNextCursor,
  initialError = null,
  limit,
  rpcFallback,
  specs,
  title,
  intervalMs = 15_000,
  stickyHeader = false,
  exportCsv = false,
}: Props) {
  const [events, setEvents] = useState(initialEvents);
  const [nextCursor, setNextCursor] = useState(initialNextCursor);
  const [error, setError] = useState<string | null>(initialError);

  const [topicQuery, setTopicQuery] = useState("");
  const [anyTopic, setAnyTopic] = useState(false);
  const filterKey = `prism:event-filter:${contractId}`;

  // The filter is kept in sessionStorage so it survives moving between views.
  useEffect(() => {
    let saved: { query?: unknown; anyTopic?: unknown } | null = null;
    try {
      saved = JSON.parse(window.sessionStorage.getItem(filterKey) ?? "null");
    } catch {
      // Storage disabled or corrupt; start unfiltered.
    }
    setTopicQuery(typeof saved?.query === "string" ? saved.query : "");
    setAnyTopic(saved?.anyTopic === true);
  }, [filterKey]);

  function updateFilter(query: string, matchAny: boolean) {
    setTopicQuery(query);
    setAnyTopic(matchAny);
    try {
      window.sessionStorage.setItem(filterKey, JSON.stringify({ query, anyTopic: matchAny }));
    } catch {
      // The filter still applies; it just won't persist.
    }
  }

  const filtering = topicQuery.trim() !== "";
  const visibleEvents = filterEventsByTopic(events, topicQuery, anyTopic);

  useEffect(() => {
    const id = setInterval(async () => {
      try {
        const res = await fetch(`/api/contract/${contractId}/events?limit=${limit}`);
        const data = await res.json();
        if (!res.ok || data.error) {
          setError(apiErrorMessage(data) ?? "The RPC node rejected the request.");
          return;
        }
        setEvents(data.events);
        setNextCursor(data.nextCursor ?? null);
        setError(null);
      } catch {
        setError("The events API could not be reached.");
      }
    }, intervalMs);
    return () => clearInterval(id);
  }, [contractId, intervalMs, limit]);

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-x-3">
        <div className={stickyHeader ? "min-w-0 sticky top-0 z-10 bg-prism-bg" : "min-w-0"}>
          <SectionHeader
            title={title}
            count={events.length}
            cap={nextCursor !== null || rpcFallback ? limit : undefined}
            live
          />
        </div>
        {exportCsv && (
          <a
            href={`/api/contract/${encodeURIComponent(contractId)}/events?format=csv`}
            className="text-sm text-prism-accent hover:underline print:hidden"
          >
            Export CSV
          </a>
        )}
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-3 print:hidden">
        <input
          type="search"
          value={topicQuery}
          onChange={(e) => updateFilter(e.target.value, anyTopic)}
          placeholder={anyTopic ? "Filter by any topic" : "Filter by topic[0]"}
          aria-label="Filter events by topic"
          className="flex-1 min-w-[160px] max-w-md bg-prism-bg border border-prism-border rounded-lg px-3 py-2 text-xs font-mono outline-none focus:border-prism-accent"
        />
        <label className="flex items-center gap-1.5 text-xs text-prism-muted">
          <input
            type="checkbox"
            checked={anyTopic}
            onChange={(e) => updateFilter(topicQuery, e.target.checked)}
          />
          Match any topic
        </label>
        {filtering && !error && (
          <span role="status" className="text-xs text-prism-muted">
            {visibleEvents.length} of {events.length} loaded events
          </span>
        )}
      </div>
      {filtering && (
        <p className="hidden print:block mb-3 text-xs text-prism-muted">
          Filtered by {anyTopic ? "any topic" : "topic[0]"} containing &quot;{topicQuery.trim()}&quot;:{" "}
          {visibleEvents.length} of {events.length} loaded events.
        </p>
      )}
      {filtering && !error && events.length > 0 && visibleEvents.length === 0 ? (
        <EmptyState>No loaded events match this topic filter.</EmptyState>
      ) : (
        <EventLog events={visibleEvents} specs={specs} error={error} />
      )}
    </>
  );
}
