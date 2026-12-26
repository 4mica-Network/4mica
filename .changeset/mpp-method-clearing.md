---
"@4mica/mpp": minor
"@4mica/sdk": minor
"@4mica/cli": patch
---

The MPP payment method is now named `clearing`. It was `credit`.

`@4mica/mpp` sends `method="clearing"` in challenges and receipts, and exports
`clearing` from `@4mica/mpp/server` and `@4mica/mpp/client` in place of
`credit`. Replace `credit.charge(...)` with `clearing.charge(...)`.

`@4mica/sdk` adds `MPP_METHOD_CLEARING` and pays a challenge under either name,
so a buyer on this version still pays a seller that has not been updated.
`4mica fetch` and `4mica mcp call` do the same. A seller on this version is
not payable by `@4mica/sdk` 2.6.0 or `@4mica/cli` 0.9.1 and earlier.

The x402 scheme name, `4mica-credit`, is unchanged.
