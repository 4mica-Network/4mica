---
"@4mica/cli": minor
---

**`4mica payments` lists what core records now.** It read core's deprecated
list of payments, which nothing adds to any more. It now lists the guarantees
the wallet was paid with in one cycle: the open cycle of `--asset`, or the one
`--cycle` names. Each line has the payer, the amount in the asset, its
settlement status, when it was signed and its request id. `--limit` and
`--after` page through a cycle; `--json` prints `{ cycle, cycleId,
guarantees, nextCursor }`. `--state` is gone: the statuses are now core's
(`SETTLED`, `FINALIZED_PAYABLE`, …).

**`4mica cycles positions` lists the closed cycles to settle**: each asset
and cycle this wallet owes or is owed in, with the amount, both deadlines and
the cycle id that `cycles pay` and `cycles claim` take. The help of those
commands pointed at `4mica cycles`, which shows only the open cycle.

**`cycles checkpoint --cycle 0x…:<start>` works.** The text id it showed in
its own example was sent to core as is, and the SDK refused it as not a
32-byte id. It is now turned into the cycle's on-chain id first; the 32-byte
id a `CHECKPOINT_REQUIRED` refusal names still works. `cycles pay` and
`cycles claim` refuse a 32-byte id before connecting, since core finds what to
pay by the text id only. Text ids are taken in any case and sent in core's
lowercase, and are refused unless the asset is 40 hex digits and the start a
plain unix time.
