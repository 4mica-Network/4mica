---
"@4mica/sdk": minor
---

**The default network is Base mainnet.** `FourMica.connect()` and
`ConfigBuilder` with no network named now connect to `base`
(`https://base.api.4mica.io/`) and its facilitator,
`https://payment.4mica.io/`, so funds are real. Name `base-sepolia` or
`ethereum-sepolia` to stay on a testnet. `DEFAULT_NETWORK` is now `"base"`.

- New `ethereum` preset: Ethereum mainnet (`eip155:1`), core at
  `https://ethereum.api.4mica.io/`. It has no hosted facilitator yet, so
  everything on it is self-funded.
- The `base` preset now brings the hosted mainnet facilitator,
  `https://payment.4mica.io/`, as the Sepolia presets bring
  `https://testnet.payment.4mica.io/`. Passing `facilitatorUrl`, or `rpcUrl`
  for a self-hosted core, still overrides it.
