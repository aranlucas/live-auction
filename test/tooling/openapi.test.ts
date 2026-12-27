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

const document = buildOpenApiDocument();

function queryParameter(path: string, name: string) {
  const parameters = document.paths?.[path]?.get?.parameters ?? [];

  return parameters.find((parameter) => "name" in parameter && parameter.name === name);
}

it("publishes the integer bounds the history and event query validators enforce", () => {
  const history = "/v1/auctions/{auctionId}/history";
  const events = "/v1/auctions/{auctionId}/events";

  expect(queryParameter(history, "limit")).toMatchObject({
    schema: { type: "integer", minimum: 1, maximum: 100 },
  });
  expect(queryParameter(history, "afterSequence")).toMatchObject({ schema: { minimum: 0 } });
  expect(queryParameter(events, "afterSequence")).toMatchObject({ schema: { minimum: 0 } });
});

it("marks the create and bid request bodies as required", () => {
  expect(document.paths?.["/v1/auctions/{auctionId}"]?.put?.requestBody).toMatchObject({
    required: true,
  });
  expect(document.paths?.["/v1/auctions/{auctionId}/bids"]?.post?.requestBody).toMatchObject({
    required: true,
  });
});

it("publishes the rule that the anti-snipe window and extension are both zero or both positive", () => {
  const schema = document.components?.schemas?.CreateAuctionInput;

  expect(schema).toMatchObject({
    anyOf: [
      { properties: { antiSnipeWindowSeconds: { const: 0 }, extensionSeconds: { const: 0 } } },
      { properties: { antiSnipeWindowSeconds: { minimum: 1 }, extensionSeconds: { minimum: 1 } } },
    ],
  });
});
