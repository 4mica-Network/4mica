---
"@4mica/x402": minor
---

The server scheme supports the `upfront` payment flow next to `authorization`,
which stays the default. A resource server that sets
`extra.paymentFlow: 'upfront'` has the guarantee issued before its handler
runs, so a payer without the collateral is refused before the seller does any
work. A handler that then fails is the seller's to refund.
