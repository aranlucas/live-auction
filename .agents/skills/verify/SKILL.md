---
name: verify
description: Verify Live Auction by running the API Worker and the web app locally, signing in as made-up users and bidding from two browser contexts. Host, start, outbid, reload, let the lot close and check the winner. Use before shipping a change to sign-in, bids, deadlines, Durable Objects, live updates, room setup or the web UI; skip for docs-only or test-only changes.
---

# Verify Live Auction

`pnpm check` covers the suites. This runs both Workers in the local Workers runtime and acts like real people: sign in, host, bid, win. `test/verify/` and `apps/web/test/verify/` replace shared auth only. Its users are made up, no secrets are needed, and nothing reaches the hosted apps. Run everything from the repository root, in one shell.

## Launch

Each run has its own state folder, portless proxy and names, so two runs can share a machine. Set all four `PORTLESS_*` variables, or this uses the proxy of the person whose machine it is.

```sh
stamp() { printf '%s\n' "$$" "$ROOT" "$RUN" "$EVIDENCE" "$PORTLESS_STATE_DIR" "$PORTLESS_PORT" "$PORTLESS_HTTPS" "$PORTLESS_SYNC_HOSTS" "${WEB_PID-}" "${API_PID-}" "${PROXY-}"; }
owned() {
  [ -n "${RUN:-}" ] && [ "$PWD" = "$ROOT" ] && [ "$(cd "$RUN" && pwd -P)" = "$RUN" ] &&
    [ -n "${EVIDENCE:-}" ] && [ "$(cd "$EVIDENCE" && pwd -P)" = "$EVIDENCE" ] &&
    [ -s "$RUN/.verify-run" ] && [ ! -L "$RUN/.verify-run" ] && [ ! -L "$RUN/portless" ] &&
    stamp | cmp -s - "$RUN/.verify-run"
}
prepare_run() {
  ROOT=$PWD RUN= WEB_PID=none API_PID=none PROXY=none
  EVIDENCE=${VERIFY_EVIDENCE:-$(mktemp -d "${TMPDIR:-/tmp}/verify.XXXXXXXXXX")} && [ -n "$EVIDENCE" ] && mkdir -p "$EVIDENCE" &&
    EVIDENCE=$(cd "$EVIDENCE" && pwd -P) &&
    PORTLESS_PORT=$(node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})') && [ -n "$PORTLESS_PORT" ] &&
    RUN=$(mktemp -d "${TMPDIR:-/tmp}/verify.XXXXXXXXXX") && [ -n "$RUN" ] && RUN=$(cd "$RUN" && pwd -P) || return 1
  export PORTLESS_PORT PORTLESS_STATE_DIR="$RUN/portless" PORTLESS_HTTPS=0 PORTLESS_SYNC_HOSTS=0 VERIFY_STATE="$RUN/state" CLOUDFLARE_DEV_REGISTRY_PATH="$RUN/registry"
  stamp > "$RUN/.verify-run" && echo "evidence: $EVIDENCE"
}
portless() { "$ROOT/node_modules/.bin/portless" "$@"; }
proxy() { exec "$ROOT/node_modules/.bin/portless" proxy start --foreground -p "$PORTLESS_PORT"; }
gone() { node -e 'try { process.kill(+process.argv[1],0); process.exit(1) } catch(e) { process.exit(e.code==="ESRCH"?0:1) }' "$1"; }
inspection_ok() {
  local rows files
  rows=$(ps -p "$$" -o pid=,ppid=) && [ "$(echo "$rows" | awk 'NF==2 && $2 ~ /^[0-9]+$/ {print $1}')" = "$$" ] &&
    files=$(lsof -a -p "$$" -d cwd -Fpn) && [ "$files" = "$(printf 'p%s\nfcwd\nn%s' "$$" "$(pwd -P)")" ]
}
child() {
  local rows files
  rows=$(ps -p "$1" -o pid=,ppid=) && [ "$(echo "$rows" | awk 'NF==2 {print $1,$2}')" = "$1 $$" ] &&
    files=$(lsof -a -p "$1" -d 0 -Fpn) && [ "$files" = "$(printf 'p%s\nf0\nn%s' "$1" "$RUN/.verify-run")" ]
}
inspect() { [ "$1" = none ] || gone "$1" || child "$1"; }
proxy_ok() {
  owned && [ "$(cat "$PORTLESS_STATE_DIR/proxy.pid" 2>/dev/null)" = "$PROXY" ] &&
    portless doctor > "$EVIDENCE/portless.txt" && grep -Fq "PID file points to the responding proxy process: $PROXY" "$EVIDENCE/portless.txt"
}
start_proxy() {
  owned && [ "$PROXY" = none ] || return 1
  proxy < "$RUN/.verify-run" > "$EVIDENCE/proxy.log" 2>&1 & PROXY=$!
  stamp > "$RUN/.verify-run" || return 1
  for attempt in {1..50}; do proxy_ok && touch "$RUN/ready" && return 0; sleep 0.2; done
  return 1
}
api() { exec "$PORTLESS" run --no-worktree --name api.verify.live-auction vite -c test/verify/vite.config.ts; }
web() { cd apps/web && exec "$PORTLESS" run --no-worktree --name verify.live-auction vite -c test/verify/vite.config.ts; }
ready() { curl -sf -m 20 --retry 60 --retry-delay 1 --retry-all-errors "$@"; }
launch() {
  prepare_run && HUSKY=0 pnpm install --frozen-lockfile &&
    (cd apps/web && ../../node_modules/.bin/cf d1 migrations apply 00000000-0000-4000-8000-000000000001 --local --persist-to "$VERIFY_STATE") || return 1
  PORTLESS=$PWD/node_modules/.bin/portless
  WEB=$(portless get verify.live-auction --no-worktree) && API=$(portless get api.verify.live-auction --no-worktree) || return 1
  export WEB API
  start_proxy || return 1
  api < "$RUN/.verify-run" > "$EVIDENCE/api.log" 2>&1 & API_PID=$!
  stamp > "$RUN/.verify-run" || return 1
  ready "$API/health" && proxy_ok || return 1
  web < "$RUN/.verify-run" > "$EVIDENCE/web.log" 2>&1 & WEB_PID=$!
  stamp > "$RUN/.verify-run" || return 1
  ready -o /dev/null -w '%{http_code}\n' "$WEB/"
}
launch
```

Wait for the first server before you start the second. `pnpm dev` also runs Vite through portless, but with the real shared auth.

Ready when `doctor` passes, not when the servers answer.

## Doctor

Read-only. Require exit code zero. Run it after launch, and again when a result looks odd.

```sh
route() { portless list --json | jq -e --arg h "$1.localhost" --argjson p "$2" 'any(.routes[]; .hostname == $h and .pid == $p)' > /dev/null && echo "ok: $1 is ours" || return 1; }
doctor() (
  set -o pipefail
  owned && inspection_ok && child "$WEB_PID" && child "$API_PID" && child "$PROXY" || return 1
  proxy_ok && echo "proxy is ours" || return 1
  route api.verify.live-auction "$API_PID" "$EVIDENCE/api.log" || return 1
  route verify.live-auction "$WEB_PID" "$EVIDENCE/web.log" || return 1
  curl -s -m 20 "$API/health" | grep -q '"environment":"verify"' && echo "ok: verify API" || return 1
  [ "$(curl -s -m 20 "$WEB/api/auth/get-session")" = null ] && echo "ok: sign-in is configured and migrated" || return 1
  echo "source: $(git rev-parse --short HEAD), $(git status --short | wc -l | tr -d ' ') uncommitted files"
)
doctor
```

Vite serves the working tree, so the source line is the build under test. Stop if Doctor returns nonzero. If the proxy fails, another process has the port: clean up and launch again.

## Drive

Define these helpers, then follow the [feature files](features/README.md). Run the ones your change touches, or all of them before a release.

```sh
pw() { owned || return 1; if [ "$1" = open ]; then touch "$RUN/browser" || return 1; fi; (cd "$EVIDENCE" && npx -y @playwright/cli@latest "-s=auction-${RUN##*.}" "$@"); }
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

Use the launch shell, even after a failed start. Each wrapper inherits the run marker on stdin. If inspection fails, keep the run and evidence and investigate before retrying.

```sh
stop_one() {
  [ "$1" = none ] || gone "$1" || {
    owned && inspection_ok && child "$1" && kill "$1" || return 1
    for attempt in {1..80}; do gone "$1" && return 0; sleep 0.1; done
    return 1
  }
}
clean_up() {
  owned && inspection_ok && inspect "$WEB_PID" && inspect "$API_PID" && inspect "$PROXY" || return 1
  [ ! -L "$PORTLESS_STATE_DIR/proxy.pid" ] || return 1
  if [ -e "$PORTLESS_STATE_DIR/proxy.pid" ] || [ -f "$RUN/ready" ]; then
    proxy_ok && routes=$(portless list --json) &&
      printf '%s\n' "$routes" | jq -e --args '.routes | type == "array" and all(.[]; (.pid | tostring) as $p | $ARGS.positional | index($p) != null)' "$WEB_PID" "$API_PID" >/dev/null || return 1
  fi
  if [ -f "$RUN/browser" ]; then pw close || return 1; fi
  stop_one "$WEB_PID" && stop_one "$API_PID" || return 1
  if [ "$PROXY" != none ]; then
    routes=$(portless list --json) && printf '%s\n' "$routes" | jq -e '.routes == []' >/dev/null || return 1
    echo "routes left: 0"
    stop_one "$PROXY" || return 1
  fi
  owned && inspection_ok && inspect "$WEB_PID" && inspect "$API_PID" && inspect "$PROXY" && rm -rf "${RUN:?}" && ls -d "$EVIDENCE" && git status --short
}
clean_up
```

## Report

Give each step you ran, the output that proves it, console errors and the paths in `$EVIDENCE`. Say that shared auth was replaced, so real accounts, the hosted Workers and Cloudflare's own D1 and Durable Objects were not tested. If a server failed, quote its log.
