---
"@4mica/sdk": minor
"@4mica/sdk-python": minor
"@4mica/sdk-rust": minor
---

Ethereum mainnet (`eip155:1`) is live, and the `ethereum` network now brings its hosted facilitator, `https://payment.4mica.io/`, as `base` does. Deposits, withdrawals, and cycle payments of ERC-20 tokens on Ethereum go gasless by default; before, the SDK had no facilitator for Ethereum and every action there was self-funded.
