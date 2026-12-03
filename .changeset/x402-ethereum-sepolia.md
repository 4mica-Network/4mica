---
"@4mica/x402": minor
---

Ethereum Sepolia (`eip155:11155111`) joins Base Sepolia and Base mainnet as a
supported network. `SUPPORTED_NETWORKS` now lists it, so
`paymentMiddlewareFromConfig` registers the 4mica scheme for it and
`FourMicaEvmScheme.create` connects to its core up front, and
`FACILITATOR_URLS` routes it to the testnet facilitator,
`https://testnet.payment.4mica.io`.

The Python package `4mica-x402` gets the same change to `SUPPORTED_NETWORKS`
and `FACILITATOR_URLS`.
