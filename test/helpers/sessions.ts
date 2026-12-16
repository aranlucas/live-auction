import assert from "node:assert/strict";
import { env } from "cloudflare:workers";
import { beforeEach } from "vitest";

beforeEach(async () => {
  assert.ok(env.AUTH_DB);
  await env.AUTH_DB.exec(
    "CREATE TABLE IF NOT EXISTS session(id TEXT PRIMARY KEY,userId TEXT,expiresAt DATE); CREATE TABLE IF NOT EXISTS account(userId TEXT PRIMARY KEY,providerId TEXT,accountId TEXT);",
  );

  const users = new Set(
    [env.AUCTION_SELLER_SUBS, env.AUCTION_BIDDER_SUBS, env.AUCTION_VIEWER_SUBS]
      .join(",")
      .split(","),
  );

  const ids = JSON.stringify([...users]);
  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare(
      "INSERT OR REPLACE INTO session SELECT 'sid-' || value, value, ? FROM json_each(?)",
    ).bind(Date.now() + 3600000, ids),
    env.AUTH_DB.prepare(
      "INSERT OR REPLACE INTO account SELECT value,'sidequest',value FROM json_each(?)",
    ).bind(ids),
  ]);
});
