---
"@4mica/x402": patch
---

Two fixes to `FourMicaEvmScheme`, both bringing it in line with the Python
package `4mica-x402`:

- After fixing a refused payment, the scheme signs the retry under the refused
  payment's request id instead of a fresh one. A refused payment can still be
  redeemed later, once checkpointed or once its timestamp has passed, and core
  issues one guarantee per request id, so a seller could previously settle both
  the refused payment and its retry. It now gets one or the other. A refused
  payment whose request id cannot be read is not retried.
- The payer's own `coreUrls` entry now takes precedence over the `extra.rpcUrl`
  a seller advertises, which still takes precedence over the hosted core. A
  seller could previously point a payer configured for one core at another of
  its choosing.

The facilitator also has a new refusal, `invalid_4mica_credit_recipient_suspended`,
for a payment whose recipient core has suspended. It used to be reported as
`invalid_4mica_credit_payer_suspended`. The scheme does not try to recover from
either.
