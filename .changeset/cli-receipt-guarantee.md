---
"@4mica/cli": patch
---

`4mica fetch --json` now includes the signed guarantee of an MPP payment, as
`payment.receipt.guarantee`. It has the form `4mica guarantees verify` reads,
so a receipt can be checked without decoding the `Payment-Receipt` header.

The checklist after `wallets create` and `init` no longer names an amount to
deposit: it read `4mica deposit 10 --asset USDC` whatever the wallet held, and
now reads `4mica deposit <amount> --asset USDC`.
