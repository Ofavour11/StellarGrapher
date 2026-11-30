import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { validate } from "@readme/openapi-parser";
import { describe, expect, it } from "vitest";
import { openApiSpec } from "./openapi";

const apiDir = path.resolve(import.meta.dirname, "../app/api");

/** `method /api/path` for every handler a route file implements, catch-all aside. */
function implementedOperations(): string[] {
  return readdirSync(apiDir, { recursive: true, encoding: "utf8" })
    .filter((file) => path.basename(file) === "route.ts" && !file.includes("[..."))
    .flatMap((file) => {
      const url = `/api/${path.dirname(file).replace(/\[(\w+)\]/g, "{$1}")}`;
      const source = readFileSync(path.join(apiDir, file), "utf8");
      // methodNotAllowed stubs are destructured, so they don't match.
      return Array.from(
        source.matchAll(/^export (?:const|async function) (GET|POST|PUT|PATCH|DELETE)\b/gm),
        (match) => `${match[1].toLowerCase()} ${url}`
      );
    })
    .sort();
}

describe("OpenAPI spec", () => {
  it("is a valid OpenAPI 3.1 document", async () => {
    // The validator may modify what it is given.
    const result = await validate(JSON.parse(JSON.stringify(openApiSpec)));
    expect(result).toMatchObject({ valid: true });
  });

  it("documents exactly the implemented routes", () => {
    const documented = Object.entries(openApiSpec.paths)
      .flatMap(([url, item]) => Object.keys(item).map((method) => `${method} ${url}`))
      .sort();
    expect(documented).toEqual(implementedOperations());
  });
});
