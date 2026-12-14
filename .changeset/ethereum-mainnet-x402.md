---
"@4mica/x402": minor
"@4mica/x402-python": minor
---

Ethereum mainnet (`eip155:1`) joins Base Sepolia, Ethereum Sepolia and Base mainnet as a supported network. `SUPPORTED_NETWORKS` now lists it, so `paymentMiddlewareFromConfig` registers the 4mica scheme for it and `FourMicaEvmScheme.create` connects to its core up front, and `FACILITATOR_URLS` routes it to the mainnet facilitator, `https://payment.4mica.io`.

The Python package `4mica-x402` gets the same change to `SUPPORTED_NETWORKS` and `FACILITATOR_URLS`.
