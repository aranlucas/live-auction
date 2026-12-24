# Bid against another person

Two bidders follow the same lot from separate browsers. A saved bid reaches both at once, and each bidder sees whether they lead.

## Sub-features

- Start a lot
- One-click bid at the next minimum, and a custom bid
- Live price and leader in the other browser
- Receipt that turns to `Outbid`
- Reload and phone layout

## How to get to it (user POV)

Sign in, then open the seller's room link, `/auctions/<lot>`. The bid button shows the next minimum. **Custom bid** takes any higher amount.

## Driving it with Playwright CLI

Preconditions: the [baseline](README.md#baseline-preconditions).

Create the lot, then open it as `bob` and, in a separate context, as `carol`. Both must show `DRAFT` and `CONNECTED`:

```sh
LOT=bid-$(date +%s); signin alice; lot $LOT 300
pw open "$WEB/auctions/$LOT?api=$API" > /dev/null && room bob && look
pw tab-new "$WEB/auctions/$LOT?api=$API" --isolated-context=carol > /dev/null && room carol && look
```

Start it as the seller. The open tab must go `LIVE` without a reload:

```sh
as alice POST $LOT/start | tail -c 5; look
```

Bid as `bob`. The receipt says `Bid accepted · €10.25`, and `carol`'s tab shows the price and leader:

```sh
pw tab-select 0 > /dev/null && tap 'Bid €10.25' && look; pw tab-select 1 > /dev/null && look
```

Outbid him as `carol`. `bob`'s receipt must end in `Outbid`:

```sh
fill 'Custom bid' 12.50 && tap 'Place bid' && look; pw tab-select 0 > /dev/null && look
```

Bid under the minimum. The price must stay €12.50:

```sh
fill 'Custom bid' 12.55 && tap 'Place bid' && look
```

Reload. The room, price and leader stay. Then check the phone layout; `true` means no sideways scroll:

```sh
pw --raw reload > /dev/null && look && pw screenshot --full-page --filename=live.png > /dev/null
pw resize 390 844 > /dev/null && pw --raw eval '() => document.documentElement.scrollWidth <= innerWidth' && pw screenshot --full-page --filename=phone.png > /dev/null
```

Check the saved events and the console. There must be exactly two `bid.accepted`, and no console errors except a possible sign-in 429:

```sh
history() { as alice GET $1/history | sed 's/ [0-9]*$//' | jq -r '[.auction.state, .auction.winnerId, .auction.currentPriceCents, (.events[].type)] | join(" ")'; }
history $LOT; pw console error; pw tab-select 1 > /dev/null; pw console error
```

## Gotchas

- Without `?api=`, the room targets the hosted staging API. Always pass it.
- The account token is only used when the room's API is the one it was issued for. A wrong `API` shows an unconnected room, not an error.
- The receipt is not kept across a reload. The price and leader are.
