import { describe, expect, it } from "vitest";
import { parseHistoryRange } from "./history-range";
import { ledgerEtag, notModified } from "./http-cache";

const parse = (query: string) => parseHistoryRange(new URL(`http://localhost/x?${query}`));

describe("parseHistoryRange (#45)", () => {
  it("returns nothing when no bounds are given", () => {
    expect(parse("limit=5")).toEqual({});
  });

  it("accepts open and closed ranges", () => {
    expect(parse("ledgerFrom=1&ledgerTo=1").range).toEqual({ ledgerFrom: 1, ledgerTo: 1 });
    expect(parse("startTime=2026-01-31T12:00:00%2B01:00").range).toEqual({
      startTime: "2026-01-31T11:00:00.000Z",
    });
  });

  it.each([
    "ledgerFrom=1&endTime=2026-01-01",
    "ledgerFrom=2&ledgerTo=1",
    "ledgerFrom=abc",
    "ledgerTo=",
    "startTime=2026-02-30",
    "startTime=2026-01-01T10:00:00",
    "startTime=yesterday",
    "startTime=2026-02-01&endTime=2026-01-01",
  ])("rejects %s", (query) => {
    expect(parse(query).error).toBeTruthy();
  });
});

describe("notModified (#46)", () => {
  const etag = ledgerEtag("ledger", 12);
  const request = (value: string) =>
    new Request("http://localhost/x", { headers: { "If-None-Match": value } });

  it("answers 304 for a matching tag, weak or strong", () => {
    for (const value of [etag, '"ledger-12"', `"other", ${etag}`]) {
      const res = notModified(request(value), etag);
      expect(res?.status).toBe(304);
      expect(res?.headers.get("Cache-Control")).toBe("public, max-age=6");
    }
  });

  it("does not match another ledger", () => {
    expect(notModified(request(ledgerEtag("ledger", 13)), etag)).toBeNull();
  });
});
