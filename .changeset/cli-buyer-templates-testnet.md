---
"@4mica/cli": patch
---

The `buyer-express` and `agent-buyer-node` templates pay on Base Sepolia unless
`FOURMICA_NETWORK` or `FOURMICA_RPC_URL` says otherwise. `@4mica/sdk` now
defaults to Base mainnet, so a project scaffolded from either template would
otherwise have moved real funds on its first live run.
