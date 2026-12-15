---
"@4mica/sdk": minor
---

`client.fetch(url, { signIn: true })` tells the seller which wallet is calling,
from the first request, with x402's `SIGN-IN-WITH-X` header. It is a signed
message, not a payment. A signature is reused for its site while sellers accept
it, about 4 minutes. Off by default, since it shows the seller the wallet's
address.

`signInHeader(signer, url)` makes the header for requests sent another way.
