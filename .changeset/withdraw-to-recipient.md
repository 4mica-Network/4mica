---
"@4mica/sdk": minor
"@4mica/cli": minor
---

Withdrawals can name who is paid. The Treasury's `requestWithdrawalTo` records a payout address with the request, and finalization pays it whoever submits.

- **SDK**: `client.withdraw.requestTo(asset, amount, recipient)` with the same routes as `request` (gasless through the facilitator's `requestTo` action, or self-funded), `WithdrawalRequestToAuthorization`, `digestForRequestWithdrawalTo` and `sig.requestWithdrawalToAuthorization`. `FourMica.withdraw(amount, { to })` does the same from a session. `WithdrawReceipt` and `WithdrawResult` carry `recipient`, and every `PendingWithdrawal` says where it pays; on a Treasury without the `withdrawalRecipient` view that is the wallet itself.
- **SDK**: `WithdrawalAlreadyRequestedError` for a second request while one is pending, which newer Treasuries refuse instead of overwriting the first.
- **SDK**: contract ABIs refreshed to 4mica-core `ed150a6`. `ClaimExceedsFundedLiquidity` and `UserShareUnderflow`, which the new ABIs drop, are still decoded for contracts deployed before.
- **CLI**: `4mica withdraw <amount> --to <address>`. The address is shown in the preview and the confirmation; `4mica withdrawals` and `withdrawals finalize` show it when a pending withdrawal pays an address other than the wallet.
