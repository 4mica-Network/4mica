---
"@4mica/cli": patch
---

`4mica auth login` no longer sends one last poll in the final millisecond
before the code expires. That poll had no time to be answered, so a sign-in it
redeemed could be reported as lost.
