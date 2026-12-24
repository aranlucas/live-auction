# Feature map

| File | Covers |
| --- | --- |
| [sign-in.md](sign-in.md) | Sign in, account token, host a lot, sign out, refused identities |
| [bidding.md](bidding.md) | Two people in one room: start, bid, outbid, reload, phone |
| [closing.md](closing.md) | Deadline, late-bid extension, winner, restart |
| [commands.md](commands.md) | API rules past the browser: roles, retries, races |

## Baseline preconditions

- `SKILL.md` Launch has run, `doctor` shows no `FAIL`, and its Drive helpers are defined in this shell.
- Users: `alice` sells, `bob` and `carol` bid, `victor` only watches. `stranger` has an account but no role. `mallory`'s profile request answers with a redirect.
- Files can run in any order. Each creates its own lots.

## Proof rules

- A screen alone is not proof. Also read the lot's `history` from the API.
- A refused action needs two checks: the refusal, and the unchanged price or state.
- Live updates must arrive without a reload. Do not reload before you look.
- Account tokens last 15 minutes. Sign-in allows three attempts in 10 seconds, shared by all users here. `signin` and `room` wait it out, so a 429 on `sign-in/social` in the console is expected.
