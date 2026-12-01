import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { stringify } from "yaml";
import { buildOpenApiDocument } from "../../src/openapi";

it("keeps the published OpenAPI YAML identical to the generated source schemas", async () => {
  const existing = await readFile(new URL("../../openapi.yaml", import.meta.url), "utf8");
  expect(existing, "openapi.yaml is stale; run pnpm openapi").toBe(
    stringify(buildOpenApiDocument(), { lineWidth: 100 }),
  );
});
