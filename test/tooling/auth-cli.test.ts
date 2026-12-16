import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, it } from "vitest";
import { z } from "zod";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function keyFiles() {
  const directory = mkdtempSync(join(tmpdir(), "auction-auth-cli-"));
  temporaryDirectories.push(directory);
  const privatePath = join(directory, "private.jwk");
  const publicPath = join(directory, "public.jwks.json");

  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", "scripts/auth-keygen.ts", privatePath, publicPath],
    { encoding: "utf8" },
  );

  expect(result.status, result.stderr).toBe(0);

  return { privatePath, publicPath };
}

it.skipIf(process.platform === "win32")("restricts the private key file to its owner", () => {
  const { privatePath } = keyFiles();
  expect(statSync(privatePath).mode & 0o777).toBe(0o600);
});

it("publishes only the public demo key", () => {
  const { publicPath } = keyFiles();

  const jwks = z
    .object({
      keys: z.tuple([z.object({ kid: z.string(), alg: z.literal("ES256") }).catchall(z.string())]),
    })
    .parse(JSON.parse(readFileSync(publicPath, "utf8")));

  expect(jwks.keys[0]).not.toHaveProperty("d");
});
