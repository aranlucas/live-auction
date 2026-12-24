# API rules the browser hides

The web app checks amounts and hides buttons, so a broken server rule can look fine on screen. These calls go straight to the API.

## Sub-features

- Minimum bid enforced by the server
- Safe retry with the same `Idempotency-Key`
- One winner when two bids race
- Seller, bidder and viewer roles
- Cancelled lots stay closed

## How to get to it (user POV)

Not visible in the web app. API clients call `/v1/auctions/<lot>`; see `openapi.yaml`.

## Driving it with curl

Preconditions: the [baseline](README.md#baseline-preconditions).

```sh
LOT=api-$(date +%s); for u in alice bob; do signin $u; done; signin carol; signin victor; lot $LOT 120
version() { as alice GET $1 | sed 's/ [0-9]*$//' | jq -c '[.auction.state, .auction.version, .auction.currentPriceCents, .auction.leaderId]'; }
```

Bid on a draft, and start as a bidder. Both must be refused, and the version stays 1:

```sh
as bob POST $LOT/bids '{"amountCents":1025}'; as bob POST $LOT/start; version $LOT
```

Start as the seller, then bid too low and as a viewer. Both must be refused, and the version stays 2:

```sh
as alice POST $LOT/start | tail -c 5; as bob POST $LOT/bids '{"amountCents":1}'; as victor POST $LOT/bids '{"amountCents":1025}'; version $LOT
```

Send one accepted bid twice with the same key. Both answer 200, and the version is 3 both times:

```sh
K=$(uuidgen); for i in 1 2; do as bob POST $LOT/bids '{"amountCents":1025}' $K | tail -c 5; version $LOT; done
```

Send the same amount from two bidders at once. One gets 200, the other is refused, and the version is 4:

```sh
as bob POST $LOT/bids '{"amountCents":2000}' > $EVIDENCE/race-bob.txt & R1=$!; as carol POST $LOT/bids '{"amountCents":2000}' > $EVIDENCE/race-carol.txt & R2=$!; wait $R1 $R2
tail -c 5 $EVIDENCE/race-bob.txt $EVIDENCE/race-carol.txt; version $LOT
```

Cancel the lot, then bid. The bid must be refused and the state stays `CANCELLED`:

```sh
as alice POST $LOT/cancel | tail -c 5; as bob POST $LOT/bids '{"amountCents":3000}'; version $LOT
```

## Gotchas

- A refusal returns HTTP 4xx with an `error.code`. Read the code, not only the status.
- A new `Idempotency-Key` is a new bid. Reuse the key only to test a retry.
- `wait` without PIDs would wait for the servers too.
