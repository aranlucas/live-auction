# Close a lot and name the winner

A lot closes itself at its deadline. A bid in the last seconds adds time, so nobody wins by surprise. The highest saved bid wins, even if the API restarts.

## Sub-features

- Countdown and close at the deadline
- Extension for late bids
- Winner in the room and in history
- State that survives a restart

## How to get to it (user POV)

Stay in a live room until the countdown ends. The label turns to `CLOSED` and Activity names the winner.

## Driving it with Playwright CLI and curl

Preconditions: the [baseline](README.md#baseline-preconditions).

Start a 25-second lot and watch it as `bob`:

```sh
LOT=close-$(date +%s); signin alice; lot $LOT 25
ends() { as alice GET $1 | sed 's/ [0-9]*$//' | jq '[.auction.state, .auction.endsAt, .auction.leaderId, .auction.winnerId]' -c; }
pw open "$WEB/auctions/$LOT?api=$API" > /dev/null
room bob && look; signin bob; signin carol
as alice POST $LOT/start | tail -c 5; as bob POST $LOT/bids '{"amountCents":1025}' | tail -c 5; ends $LOT
```

Restart the API with the lot live. The leader and deadline must not change, and the tab must reconnect:

```sh
kill $API_PID; wait $API_PID; api >> $EVIDENCE/api.log 2>&1 & API_PID=$!
curl -s -o /dev/null --retry 40 --retry-delay 1 --retry-connrefused $API/health; ends $LOT; doctor
```

Bid in the last 10 seconds. `endsAt` must grow by up to 10 seconds, once:

```sh
E=$(ends $LOT | jq '.[1]'); W=$(( E / 1000 - $(date +%s) - 6 )); [ $W -gt 0 ] && sleep $W
as carol POST $LOT/bids '{"amountCents":1100}' | tail -c 5; ends $LOT; look
```

Wait for the real deadline. The room, Activity and history must agree on `carol` at €11:

```sh
pw --raw run-code 'async page => { await page.locator(".state-label", { hasText: "CLOSED" }).waitFor({ timeout: 40000 }) }'
look; pw --raw eval '() => document.querySelector(".activity-row").innerText.replace(/\s+/g, " ")'
pw screenshot --filename=closed.png > /dev/null; ends $LOT
```

A bid after the close must be refused, and the winner must stay:

```sh
as bob POST $LOT/bids '{"amountCents":9900}'; ends $LOT
```

## Gotchas

- Read the deadline from the API. The countdown in the page is rounded.
- After the restart the page can show `RECONNECTING` for a few seconds.
- The restart starts a new process, so `API_PID` changes. The commands above keep it current for clean up.
