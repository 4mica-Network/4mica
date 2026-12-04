---
"@4mica/sdk": minor
---

**`payment.listReceived` reads what core records now.** It called core's
`GET /core/recipients/{r}/payments`, which core has deprecated: nothing
records the payments it lists any more, so it only returned old rows. It now
reads `GET /core/recipients/{r}/guarantees` and takes the cycle to list, the
same way `listIssued` does:

```ts
const page = await client.payment.listReceived(cycleId, { limit, after });
```

`cycleId` is the cycle's on-chain `bytes32` id (`cycleId` on a position or on
`payment.activeCycle(asset)`), and the page is a `RecipientGuaranteesPage`:
`cycleId`, `cycleIdText`, `assetAddress`, `recipient`, `guarantees`
(`RecipientGuaranteeInfo`: `guaranteeId`, `payer`, `reqId`, `amount`,
`timestamp`, `status`) and `nextCursor`. **This changes the signature on
purpose**: a call with no arguments is now a type error rather than a list
that silently stopped growing.

On `RpcProxy`, `listRecipientGuarantees(recipient, cycleId, page?)` is new.
`listRecipientPayments` and `RecipientPaymentInfo` stay, as core still serves
the route, and are marked `@deprecated`.

`cycleIdFromText(text)` derives a cycle's on-chain id from its text id
(`<asset address>:<period start>`), as core does: keccak256 of the text.

`X402Flow.signPayment` and `signPaymentV2` take `{ reqId }`, to sign a retry
of a refused payment under the refused one's request id, as the Python SDK's
`sign_payment(req_id=)` does.
