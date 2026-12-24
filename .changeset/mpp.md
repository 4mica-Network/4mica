---
"@4mica/mpp": minor
---

New package: 4Mica credit as a payment method for the Machine Payments
Protocol, built on `mppx`. The method is `credit` with the `charge` intent.
`credit.charge` from `@4mica/mpp/server` verifies and settles through the 4Mica
facilitator and puts the guarantee on the receipt, over HTTP and over MCP.
`credit.charge` from `@4mica/mpp/client` lets an `mppx` client pay with a 4Mica
client.
