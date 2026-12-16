---
"@4mica/cli": minor
---

`4mica fetch --sign-in` and `4mica proxy --sign-in` tell the seller which
wallet is calling, with x402's `SIGN-IN-WITH-X` header on the first request.
It is a signed message, not a payment. Off by default. A url that redirects to
another site stops the command with `SIGN_IN_REDIRECT`.
