---
name: verify
description: Verify Live Auction by running the API Worker and the web app locally and bidding from two browser contexts. Create, start, outbid, reload, let the lot close and check the winner. Use before shipping a change to bids, deadlines, Durable Objects, live updates, room setup or the web UI; skip for docs-only or test-only changes.
---

# Verify Live Auction

`pnpm check` covers the suites. This runs both Workers in the local Workers runtime and bids like two people. No secrets are needed: the `e2e` mode trusts the synthetic key in `test/helpers/auth.ts`. Never point it at the hosted API.

## Launch

The web app must be on port 3000, because the API's `e2e` mode allows only `http://127.0.0.1:3000`.

```sh
OUT=$(mktemp -d); echo $OUT; API=http://127.0.0.1:8791; LOT=verify-$(date +%s)
pnpm install --frozen-lockfile
node_modules/.bin/vite --mode e2e --host 127.0.0.1 --port 8791 --strictPort > $OUT/api.log 2>&1 & echo $! > $OUT/api.pid
(cd apps/web && exec node_modules/.bin/vite --host 127.0.0.1 --port 3000 --strictPort) > $OUT/web.log 2>&1 & echo $! > $OUT/web.pid
curl -s --retry 40 --retry-delay 1 --retry-connrefused $API/health; echo
curl -s -o /dev/null -w '%{http_code}\n' --retry 40 --retry-delay 1 --retry-connrefused http://127.0.0.1:3000/
pw() { (cd $OUT && npx -y @playwright/cli@latest -s=auction "$@"); }
tap() { pw --raw click "getByRole('button', { name: '$1' })"; }
fill() { pw --raw fill "getByLabel('$1', { exact: true })" "$2"; }
mint() { node --input-type=module -e "import { tokenFor } from './test/helpers/auth.ts'; console.log(await tokenFor('$1', '$2'))"; }
look() { sleep 1; pw --raw eval '() => ["state-label", "current-price", "bid-receipt", "connection"].map(c => document.querySelector("." + c)?.innerText.replace(/\s+/g, " ")).join(" | ")'; }
# enter <seller> <bidder>: fill room setup in the current tab and connect
enter() {
  pw --raw run-code 'async page => { await page.locator("body[data-hydrated=true]").waitFor() }'
  tap 'Room setup'; pw --raw click 'details.advanced-setup > summary'
  fill 'API base URL' $API; fill 'Auction ID' $LOT
  [ -n "$1" ] && fill 'Seller token' "$(mint $1 seller)"
  fill 'Bidder token' "$(mint $2 bidder)"; fill 'Viewer token' "$(mint e2e-viewer viewer)"
  tap 'Connect room'
}
```

Tokens last 15 minutes; run `enter` again after that. `cloudflare.config.ts` lists the allowed test accounts. A new shell needs the variables and functions again.

## Drive

```sh
# A two-minute lot in the API, then the seller and first bidder in one browser context
curl -s -X PUT $API/v1/auctions/$LOT -H "Authorization: Bearer $(mint e2e-seller seller)" -H 'Content-Type: application/json' -d '{"title":"Verify camera","currency":"EUR","startPriceCents":1025,"minIncrementCents":10,"durationSeconds":120,"antiSnipeWindowSeconds":10,"extensionSeconds":10}' | head -c 200; echo
pw open "http://127.0.0.1:3000/?api=$API" && enter e2e-seller e2e-bidder && look      # DRAFT, connected
# The second bidder in a separate context
pw tab-new "http://127.0.0.1:3000/?api=$API" --isolated-context=guest && enter '' integration-next-bidder && look
# Start in one, both go LIVE; each bid shows in the other context without a reload
pw tab-select 0 && tap 'Start lot' && look && tap 'Bid €10.25' && look
pw tab-select 1 && look && fill 'Custom bid' 12.50 && tap 'Place bid' && look
pw tab-select 0 && look
# A bid under the minimum must not change the price
fill 'Custom bid' 12.55 && tap 'Place bid' && look
# Reload keeps the room and the price
pw --raw reload && look && pw screenshot --full-page --filename=live.png
# Phone: true means no sideways scroll
pw tab-select 1 && pw resize 390 844 && pw --raw eval '() => document.documentElement.scrollWidth <= innerWidth' && pw screenshot --full-page --filename=phone.png
# Wait for the real deadline: both contexts must close with the same winner and price
pw --raw run-code 'async page => { await page.locator(".state-label", { hasText: "CLOSED" }).waitFor({ timeout: 130000 }) }'
look; pw --raw eval '() => document.querySelector(".activity-list").innerText.split("\n")[0]'
pw tab-select 0 && look
curl -s $API/v1/auctions/$LOT/history -H "Authorization: Bearer $(mint e2e-viewer viewer)" | node -pe 'const h = JSON.parse(require("fs").readFileSync(0)); [h.auction.winnerId, h.auction.currentPriceCents, ...h.events.map(e => e.type)].join(" ")'
pw console error && pw tab-select 1 && pw console error
```

Open both screenshots.

The only expected console error is a 503 from `/api/auth/get-session`: sign-in has no secrets here.

Then try to break your change:

- Send a low bid straight to the API, past the browser's own check: `POST $API/v1/auctions/$LOT/bids` with `{"amountCents": 1}` and an `Idempotency-Key`. Then repeat an accepted bid with the same key: no second event.
- Post the same amount from both bidders at once (`curl ... & curl ... & wait`). Exactly one wins.
- Bid inside the last 10 seconds. The countdown must grow in both contexts, once per bid.
- Kill the API (`kill $(cat $OUT/api.pid)`), run its launch line again, and wait for `CONNECTED`. The price and leader must survive.
- Use a bidder token to start or cancel a lot, and bid on a `DRAFT`, `CLOSED` or cancelled lot. All must be refused.
- Press **Create demo lot** in an empty room, then **Cancel lot** in one context while the other is about to bid.

## Clean up

```sh
pw close; kill $(cat $OUT/api.pid) $(cat $OUT/web.pid)
```

## Report

Give each step you ran, the output that proves it, console errors, and the file paths in `$OUT`. Say that sign-in was not verified: it needs a shared-auth client and a real account. If a server failed, quote `$OUT/api.log` or `$OUT/web.log`.
