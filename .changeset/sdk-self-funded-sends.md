---
"@4mica/sdk": patch
---

Self-funded transactions hold up behind an RPC endpoint whose nodes do not all
see the same block, as a load-balanced public one does.

- A transaction's nonce moves on from the last one the node accepted, even if
  the node that answers the next count has not seen it yet. Before, a deposit
  sent right after its approval could be refused with `nonce too low`. A send
  that fails before the broadcast gives its nonce back, and after a receipt
  that never came the count is read from the node again.
- A send that would revert is tried again, up to three times over a second,
  when one of the wallet's own transactions was mined in the last 15 seconds.
  Before, a deposit could be refused with `transfer amount exceeds allowance`
  by a node that had not caught up with the approval. Nothing is broadcast
  until a try passes, and a revert at any other time is reported at once.
- A revert that carries a reason now says it: `deposit failed: reverted:
  ERC20: transfer amount exceeds allowance`, where it read `reverted with
  Error`. Aave's numeric reasons are spelled out, e.g. `reverted: 51 (Aave:
  supply cap exceeded)`.
