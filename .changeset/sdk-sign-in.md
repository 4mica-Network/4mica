---
"@4mica/sdk": minor
---

`client.fetch(url, { signIn: true })` tells the seller which wallet is calling,
from the first request, with x402's `SIGN-IN-WITH-X` header. It is a signed
message, not a payment. A signature is reused for its site for 2 minutes. A
redirect to another site stops the request with `SignInRedirectError`, before
anything is paid. Off by default, since it shows the seller the wallet's
address.

`signInHeader(signer, url)` makes the header for requests sent another way,
and `fetchSignedIn(fetch, request)` sends one without following a redirect to
another site.
