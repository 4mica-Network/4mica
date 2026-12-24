---
"@4mica/sdk": patch
---

A sponsored withdrawal, claim or payment that the facilitator already
submitted is no longer sent a second time, self-funded. On withdrawals,
`settlement_pending`, `invalid_transaction_state` and `duplicate_in_flight`
used to start the self-funded fallback, and on claims and payments
`duplicate_in_flight` did. Each now surfaces as a `FacilitatorRejectedError`,
as it does in the Python SDK.
