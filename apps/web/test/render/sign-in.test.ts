// Node's fetch accepts options that the Workers runtime rejects, so test/auth.test.ts cannot
// show that the deployed Worker really requests UserInfo.
import { decodeJwt } from "jose";
import { afterEach, beforeEach, expect, it } from "vitest";
import { z } from "zod";
import { redirectTarget, startBuiltWorker, userInfoUrl } from "./built-worker";

let worker: Awaited<ReturnType<typeof startBuiltWorker>>;

beforeEach(async () => {
  worker = await startBuiltWorker();
});

afterEach(async () => {
  await worker.dispose();
});

it("signs in through shared auth in the Workers runtime", async () => {
  const callback = await worker.signIn();
  expect(callback.status).toBe(302);
  expect(worker.requests).toContain(userInfoUrl);

  const token = await worker.call("token");
  expect(token.status).toBe(200);
  const claims = decodeJwt(z.object({ token: z.string() }).parse(await token.json()).token);
  expect(claims.sub).toBe("shared-id");
});

it("refuses a redirecting UserInfo response without following it", async () => {
  worker.redirectUserInfo();
  await worker.signIn();
  expect(worker.requests).toContain(userInfoUrl);
  expect(worker.requests).not.toContain(redirectTarget);
  expect((await worker.call("token")).status).toBe(401);
});
