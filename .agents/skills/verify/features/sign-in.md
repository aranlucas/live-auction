# Sign in and host a lot

People sign in through the shared auth. The web app then keeps its own session and signs the short-lived token that the auction API accepts. Hosting needs a seller account.

## Sub-features

- Redirect sign-in with PKCE, state and nonce
- Account token for the auction API
- Host a lot from the header
- Sign out, which ends API access at once
- Refusal of a bad identity

## How to get to it (user POV)

Open the web app and choose **Sign in** in the header. After sign-in the header shows the account name, **Host a lot** and **Sign out**.

## Driving it with Playwright CLI and curl

Preconditions: the [baseline](README.md#baseline-preconditions).

Sign in as the seller. The header must show `alice`, `Host a lot` and `Sign out`:

```sh
pw open "$WEB/" > /dev/null
pw --raw run-code 'async page => { await page.locator("body[data-hydrated=true]").waitFor() }'
tap 'Sign in' && pw --raw click "getByRole('link', { name: 'Sign in as alice' })"
pw --raw run-code 'async page => { await page.getByRole("button", { name: "Host a lot" }).click(); return page.url() }'
pw --raw eval '() => document.querySelector(".header-actions").innerText.replace(/\s+/g, " ")'
```

Create and start the lot. It must go `DRAFT`, then `LIVE`, and stay `CONNECTED`:

```sh
tap 'Create demo lot' && look && tap 'Start lot' && look
pw screenshot --filename=hosted.png > /dev/null
```

Check what the Worker asked shared auth for. The list must include `/oauth2/userinfo`:

```sh
curl -s $WEB/verify/requests; echo
```

A redirecting profile must not sign anyone in. The flow ends on `error=unable_to_get_user_info`, the token call is a 401, and `/moved` must not be in the list:

```sh
signin mallory
curl -s -b $VERIFY_STATE/mallory.jar $WEB/api/auth/token -w ' %{http_code}\n'
curl -s $WEB/verify/requests | grep -c /moved
```

An account without a role gets a 403 that names the account:

```sh
signin stranger; as stranger GET any-lot
```

Sign out. A token issued before it must stop working, 200 and then 401:

```sh
signin victor; T=$(token victor); LOT=signout-$(date +%s); signin alice; lot $LOT 60
curl -s -o /dev/null -w '%{http_code}\n' $API/v1/auctions/$LOT -H "Authorization: Bearer $T"
curl -s -b $VERIFY_STATE/victor.jar -X POST $WEB/api/auth/sign-out -H "Origin: $WEB" -H 'Content-Type: application/json' -d '{}'; echo
curl -s -o /dev/null -w '%{http_code}\n' $API/v1/auctions/$LOT -H "Authorization: Bearer $T"
tap 'Sign out'; sleep 1; pw --raw eval '() => document.querySelector(".header-actions").innerText.replace(/\s+/g, " ")'
```

The header must show **Sign in** again.

## Gotchas

- Node accepts fetch options that the Workers runtime rejects. A green `apps/web/test/auth.test.ts` does not prove sign-in; this journey does. So does `pnpm --filter gavel-live-web test:render`, but it runs the last build: run `pnpm --filter gavel-live-web build` first, or it tests old code.
- Editing `apps/web/test/verify/worker.ts` during a run makes new signing keys. Launch again.
