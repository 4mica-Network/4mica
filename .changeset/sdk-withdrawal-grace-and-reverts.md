---
"@4mica/sdk": patch
---

**`withdrawals()` says when a withdrawal can really be finalized.** `readyAt`
was the request's time plus the Treasury's current grace period, but the
Treasury stores the grace period with each request and finalizes against that
one. After the grace period changed, `readyAt` and `ready` were wrong, and
`finalizeWithdrawal` either refused a withdrawal that was ready or tried one
the Treasury refused with `GracePeriodNotElapsed`. Both now read the stored request
(`withdrawalRequests(user, asset)`), also exposed as
`gateway.withdrawalRequest(asset)`.

**More reverts are typed.** A claim on a cycle that is not fully funded yet,
the usual reason a claim is early, now throws `CycleUnderfundedError` (with
`.available` and `.required`) instead of a plain `ContractError`. Also new:
`ClaimedCreditExceedsCommittedError`, `ResolvedDebitExceedsCommittedError`,
`ClaimConversionShortfallError`, `NativeAssetUnsupportedError`,
`InvalidSignatureError`, `ReconciliationLossError`,
`EthReconciliationLossError` and `UserShareUnderflowError`. Each extends
`ContractError`.

A payment or claim moves escrow through the Treasury, and a Treasury error
raised inside it, such as `EnforcedPause` or `EscrowUnderflow`, used to come
back as `UnknownRevertError`. It now decodes to its typed error too.
