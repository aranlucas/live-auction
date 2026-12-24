---
name: verify
description: Verify Live Auction by running the API Worker and the web app locally, signing in as made-up users and bidding from two browser contexts. Host, start, outbid, reload, let the lot close and check the winner. Use before shipping a change to sign-in, bids, deadlines, Durable Objects, live updates, room setup or the web UI; skip for docs-only or test-only changes.
---

# Verify Live Auction

`pnpm check` covers the suites. This runs both Workers in the local Workers runtime and acts like real people: sign in, host, bid, win. `test/verify/` and `apps/web/test/verify/` replace shared auth only. Its users are made up, no secrets are needed, and nothing reaches the hosted apps. Run everything from the repository root, in one shell.

## Launch

Each run has its own empty state folder. Two runs can share a machine if each sets its own `WEB` and `API` ports first.

```sh
export WEB=${WEB:-http://127.0.0.1:3000} API=${API:-http://127.0.0.1:8791} VERIFY_STATE=$(mktemp -d)
EVIDENCE=${VERIFY_EVIDENCE:-$(mktemp -d)}; mkdir -p $EVIDENCE; echo "evidence: $EVIDENCE"
pnpm install --frozen-lockfile
(cd apps/web && ../../node_modules/.bin/cf d1 migrations apply 00000000-0000-4000-8000-000000000001 --local --persist-to $VERIFY_STATE)
api() { exec node_modules/.bin/vite -c test/verify/vite.config.ts; }
web() { cd apps/web && exec node_modules/.bin/vite -c test/verify/vite.config.ts; }
api > $EVIDENCE/api.log 2>&1 & API_PID=$!
web > $EVIDENCE/web.log 2>&1 & WEB_PID=$!
curl -s --retry 40 --retry-delay 1 --retry-connrefused $API/health; echo
curl -s -o /dev/null -w '%{http_code}\n' --retry 40 --retry-delay 1 --retry-connrefused $WEB/
```

Ready when `doctor` passes, not when the ports answer.

## Doctor

Read-only. Run it after launch, and again when a result looks odd.

```sh
doctor() {
  [ "$(lsof -nP -t -iTCP:${API##*:} -sTCP:LISTEN)" = "$API_PID" ] && echo "ok: API port is ours" || echo "FAIL: API port"
  [ "$(lsof -nP -t -iTCP:${WEB##*:} -sTCP:LISTEN)" = "$WEB_PID" ] && echo "ok: web port is ours" || echo "FAIL: web port"
  curl -s $API/health | grep -q '"environment":"verify"' && echo "ok: verify API" || echo "FAIL: not the verify API"
  [ "$(curl -s $WEB/api/auth/get-session)" = null ] && echo "ok: sign-in is configured and migrated" || echo "FAIL: sign-in, read $EVIDENCE/web.log"
  echo "source: $(git rev-parse --short HEAD), $(git status --short | wc -l | tr -d ' ') uncommitted files"
}
doctor
```

Vite serves the working tree, so the source line is the build under test. Stop at the first `FAIL`.

## Drive

Define these helpers, then follow the [feature files](features/README.md). Run the ones your change touches, or all of them before a release.

```sh
pw() { (cd $EVIDENCE && npx -y @playwright/cli@latest -s=auction-${WEB##*:} "$@"); }
tap() { pw --raw click "getByRole('button', { name: '$1' })"; }
fill() { pw --raw fill "getByLabel('$1', { exact: true })" "$2"; }
# look: state | price and leader | bid receipt | connection, from the current tab
look() { sleep 1; pw --raw eval '() => ["state-label", "current-price", "bid-receipt", "connection"].map(c => document.querySelector("." + c)?.innerText.replace(/\s+/g, " ")).join(" | ")'; }
# room <user>: sign in from the lot page in the current tab, waiting out the rate limit
room() { pw --raw run-code "async page => { await page.locator('body[data-hydrated=true]').waitFor(); const link = page.getByRole('link', { name: 'Sign in as $1' }); for (let i = 0; i < 5 && !(await link.isVisible()); i++) { await page.getByRole('button', { name: 'Sign in' }).click(); await link.waitFor({ timeout: 4000 }).catch(() => {}); } await link.click(); await page.locator('.is-connected').waitFor(); }"; }
# signin <user>: the redirect flow with curl; cookies stay in the state folder. Retries wait out the rate limit
signin() {
  J=$VERIFY_STATE/$1.jar
  U=$(curl -sf --retry 4 --retry-delay 4 -b $J -c $J $WEB/api/auth/sign-in/social -H "Origin: $WEB" -H 'Content-Type: application/json' -d "{\"provider\":\"sidequest\",\"callbackURL\":\"$WEB/\"}" | jq -r .url)
  curl -s -o /dev/null -L -b $J -c $J -w '%{url_effective}\n' "$U&user=$1"
}
token() { curl -s -b $VERIFY_STATE/$1.jar $WEB/api/auth/token | jq -r .token; }
# as <user> <method> <path> [body] [idempotency key]: one API call, prints body and status
as() { curl -s -w ' %{http_code}\n' -X $2 $API/v1/auctions/$3 -H "Authorization: Bearer $(token $1)" -H 'Content-Type: application/json' -H "Idempotency-Key: ${5:-$(uuidgen)}" ${4:+-d "$4"}; }
# lot <id> <seconds>: alice creates a draft; a bid in the last 10 seconds adds 10
lot() { as alice PUT $1 "{\"title\":\"Verify camera\",\"currency\":\"EUR\",\"startPriceCents\":1025,\"minIncrementCents\":10,\"durationSeconds\":$2,\"antiSnipeWindowSeconds\":10,\"extensionSeconds\":10}" | tail -c 5; }
```

## Evidence

Everything goes to `$EVIDENCE`, outside the repository: both server logs, screenshots and page snapshots. For each step keep the action and the resulting state. Check the saved events with `history` as well as the screen, and open every screenshot.

## Clean up

```sh
pw close; kill $API_PID $WEB_PID; wait $API_PID $WEB_PID
rm -rf "${VERIFY_STATE:?}"
lsof -nP -iTCP:${WEB##*:} -iTCP:${API##*:} -sTCP:LISTEN || echo "ports free"
ls $EVIDENCE; echo "evidence kept: $EVIDENCE"
```

## Report

Give each step you ran, the output that proves it, console errors and the paths in `$EVIDENCE`. Say that shared auth was replaced, so real accounts, the hosted Workers and Cloudflare's own D1 and Durable Objects were not tested. If a server failed, quote its log.
