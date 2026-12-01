import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { middleware } from "./middleware";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function requestId(sent?: string) {
  const headers: Record<string, string> = sent === undefined ? {} : { "x-request-id": sent };
  const res = middleware(new NextRequest("http://localhost/api/fees", { headers }));
  const id = res.headers.get("x-request-id");
  // The route handler must see the same ID the client is given.
  expect(res.headers.get("x-middleware-request-x-request-id")).toBe(id);
  return id;
}

describe("X-Request-ID middleware", () => {
  it("generates a UUID v4", () => {
    expect(requestId()).toMatch(UUID_V4);
  });

  it("echoes the client's ID", () => {
    expect(requestId("client-abc-123")).toBe("client-abc-123");
  });

  it("replaces an unusable ID", () => {
    expect(requestId("x".repeat(129))).toMatch(UUID_V4);
    expect(requestId("has space")).toMatch(UUID_V4);
  });
});
