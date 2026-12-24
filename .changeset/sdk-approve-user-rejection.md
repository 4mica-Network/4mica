---
"@4mica/sdk": patch
---

Rejecting an ERC-20 approval in the wallet no longer brings up a second request
to approve zero. Accepting that one would have wiped the standing allowance.
