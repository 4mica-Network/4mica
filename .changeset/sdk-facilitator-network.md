---
"@4mica/sdk": patch
---

Every request to the facilitator now names the client's network
(`network: "eip155:<chainId>"`). A facilitator that serves several networks
routes on it; before, it fell back to its first configured network, so a
gasless deposit, withdrawal, payment or claim on any other network was sent to
the wrong chain and failed with `chain_unavailable`.

The `ethereum-sepolia` preset now brings the hosted testnet facilitator,
`https://testnet.payment.4mica.io/`, so deposits, withdrawals and settlement
there are gasless by default, as on Base Sepolia.
