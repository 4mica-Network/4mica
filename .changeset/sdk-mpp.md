---
"@4mica/sdk": minor
---

`client.fetch` and `client.callTool` pay Machine Payments Protocol sellers that
offer the `credit` method, under the same spend limits as x402. `protocols`
now defaults to `["x402", "mpp"]`; pass `["x402"]` to keep to x402.

`MppFlow` signs a `credit` charge for a challenge, and `parseChallenges`,
`serializeCredential`, `parseReceipt` and `creditReqId` read and write the
`Payment` headers for code that sends requests another way.

A custom `PaymentProtocol` now names its transports in `transports`, with one
for `http` and one for `mcp`.
