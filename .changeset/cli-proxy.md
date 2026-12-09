---
"@4mica/cli": minor
---

**`4mica proxy <upstream>` pays for tools that cannot.** It listens on
127.0.0.1 and forwards each request to the upstream url, paying the ones that
answer 402 from this wallet, within `--max` and `--total`, so a tool such as
`cast` can use a paid RPC endpoint by url. `--port` picks the port (any free
one by default), `--idle-timeout` stops it after that many seconds without a
request, and `--state-file` writes its pid and url to a file while it runs, so
a script can start one and reuse it; a second proxy for the same file fails
with `PROXY_RUNNING`.

`fetch` now fixes a refused payment the payer can fix, such as a checkpoint
core asks for, and pays once more, through `@4mica/sdk`.
