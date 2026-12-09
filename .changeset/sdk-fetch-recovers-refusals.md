---
"@4mica/sdk": minor
---

**`FourMica#fetch` recovers from refusals the payer can fix.** When the seller
refuses a payment because core wants a checkpoint, or the payment carried a
stale cycle or clock, or it came before a checkpoint cutoff, `fetch` fixes it
and pays once more, under the refused payment's request id, so the seller can
redeem only one of the two. Anything else still comes back as the 402.

`recoverRefusedPayment` and its `RecoveringPayer` and `PaymentRefusal` types
are exported, moved from `@4mica/x402`, for callers that sign payments
themselves.
