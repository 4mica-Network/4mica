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
(`<asset address>:<period start>`), as core does: keccak256 of the text. It
throws a `ValidationError` for anything core does not write: an asset that is
not 40 lowercase hex digits, or a start with a sign, a leading zero, or past
an i64. `isCycleIdText(text)` checks the same.

**Migrating from 2.0:** replace `client.payment.listReceived()` with
`client.payment.listReceived(cycleId, { limit, after })` and read
`page.guarantees`, following `page.nextCursor`. `cycleId` is a position's
`cycleId` or `(await client.payment.activeCycle(asset)).cycleId`. Code that
calls `rpc.listRecipientPayments` keeps working, with a deprecation warning
from your editor.

`X402Flow.signPayment` and `signPaymentV2` take `{ reqId }`, to sign a retry
of a refused payment under the refused one's request id, as the Python SDK's
`sign_payment(req_id=)` does.
