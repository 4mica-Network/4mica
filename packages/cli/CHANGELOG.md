# @4mica/cli

## 0.9.2

### Patch Changes

- 63f57f4: The MPP payment method is now named `clearing`. It was `credit`.

  `@4mica/mpp` sends `method="clearing"` in challenges and receipts, and exports
  `clearing` from `@4mica/mpp/server` and `@4mica/mpp/client` in place of
  `credit`. Replace `credit.charge(...)` with `clearing.charge(...)`.

  `@4mica/sdk` adds `MPP_METHOD_CLEARING` and pays a challenge under either name,
  so a buyer on this version still pays a seller that has not been updated.
  `4mica fetch` and `4mica mcp call` do the same. A seller on this version is
  not payable by `@4mica/sdk` 2.6.0 or `@4mica/cli` 0.9.1 and earlier.

  The x402 scheme name, `4mica-credit`, is unchanged.

- Updated dependencies [63f57f4]
  - @4mica/sdk@2.7.0

## 0.9.1

### Patch Changes

- 68e8800: `4mica fetch --json` now includes the signed guarantee of an MPP payment, as
  `payment.receipt.guarantee`. It has the form `4mica guarantees verify` reads,
  so a receipt can be checked without decoding the `Payment-Receipt` header.

  The checklist after `wallets create` and `init` no longer names an amount to
  deposit: it read `4mica deposit 10 --asset USDC` whatever the wallet held, and
  now reads `4mica deposit <amount> --asset USDC`.

## 0.9.0

### Minor Changes

- 35d775c: `4mica fetch`, for urls and for MCP tools, and `4mica proxy` pay Machine
  Payments Protocol sellers that offer the `credit` method. `--dry-run` lists
  their offers next to x402 ones.

  `4mica fetch --json` adds the seller's receipt to `payment.receipt` when a
  request was paid over MPP.

### Patch Changes

- 6b7a434: `4mica auth login` no longer sends one last poll in the final millisecond
  before the code expires. That poll had no time to be answered, so a sign-in it
  redeemed could be reported as lost.
- Updated dependencies [35d775c]
- Updated dependencies [5942534]
  - @4mica/sdk@2.6.0

## 0.8.0

### Minor Changes

- a1b2cfe: `4mica fetch --sign-in` and `4mica proxy --sign-in` tell the seller which
  wallet is calling, with x402's `SIGN-IN-WITH-X` header on the first request.
  It is a signed message, not a payment. Off by default. A url that redirects to
  another site stops the command with `SIGN_IN_REDIRECT`.

### Patch Changes

- Updated dependencies [a1b2cfe]
  - @4mica/sdk@2.5.0

## 0.7.0

### Minor Changes

- 51cdf7b: `4mica fetch --mcp <url>` lists an MCP server's tools, and `4mica fetch --mcp
<url> <tool> -d '<arguments>'` calls one, paying it in 4mica credit if it asks
  (x402 over MCP), with the same `--max`, `--pay-to`, `--yes`, `--dry-run` and
  `-o` as any other `fetch`.

### Patch Changes

- Updated dependencies [330091c]
- Updated dependencies [51cdf7b]
  - @4mica/sdk@2.4.0

## 0.6.0

### Minor Changes

- b2ac8f2: Withdrawals can name who is paid. The Treasury's `requestWithdrawalTo` records a payout address with the request, and finalization pays it whoever submits.

  - **SDK**: `client.withdraw.requestTo(asset, amount, recipient)` with the same routes as `request` (gasless through the facilitator's `requestTo` action, or self-funded), `WithdrawalRequestToAuthorization`, `digestForRequestWithdrawalTo` and `sig.requestWithdrawalToAuthorization`. `FourMica.withdraw(amount, { to })` does the same from a session. `WithdrawReceipt` and `WithdrawResult` carry `recipient`, and every `PendingWithdrawal` says where it pays; on a Treasury without the `withdrawalRecipient` view that is the wallet itself.
  - **SDK**: `WithdrawalAlreadyRequestedError` for a second request while one is pending, which newer Treasuries refuse instead of overwriting the first.
  - **SDK**: contract ABIs refreshed to 4mica-core `ed150a6`. `ClaimExceedsFundedLiquidity` and `UserShareUnderflow`, which the new ABIs drop, are still decoded for contracts deployed before.
  - **CLI**: `4mica withdraw <amount> --to <address>`. The address is shown in the preview and the confirmation; `4mica withdrawals` and `withdrawals finalize` show it when a pending withdrawal pays an address other than the wallet.

### Patch Changes

- Updated dependencies [b2ac8f2]
  - @4mica/sdk@2.3.0

## 0.5.0

### Minor Changes

- ff231a7: **`4mica proxy <upstream>` pays for tools that cannot.** It listens on
  127.0.0.1 and forwards each request to the upstream url, paying the ones that
  answer 402 from this wallet, within `--max` and `--total`, so a tool such as
  `cast` can use a paid RPC endpoint by url. `--port` picks the port (any free
  one by default), `--idle-timeout` stops it after that many seconds without a
  request, and `--state-file` writes its pid and url to a file while it runs, so
  a script can start one and reuse it; a second proxy for the same file fails
  with `PROXY_RUNNING`.

  `fetch` now fixes a refused payment the payer can fix, such as a checkpoint
  core asks for, and pays once more, through `@4mica/sdk`.

- ff231a7: `withdrawals request` can ask for up to the whole deposit, not only what is available, and `all` asks for all of it. When the amount includes locked collateral, the preview says so.

### Patch Changes

- Scaffolded projects use `@x402/core`, `@x402/express` and `@x402/fetch` 2.33.0
  (was 2.28.0) and `express` `^5.3.0`, which carry fixes for GHSA-mrhx-c7xc-m3w5
  and GHSA-jqcg-44mw-7w3h.
- Updated dependencies [ff231a7]
  - @4mica/sdk@2.2.0

## 0.4.0

### Minor Changes

- 5b437de: The CLI can now sign in to a 4Mica account, the way `gh auth login` does.

  ```bash
  4mica auth login      # shows a one-time code, opens the dashboard to approve it
  4mica auth status
  4mica wallets link    # link the wallet in use to the account
  4mica account
  4mica auth logout
  ```

  New commands: `auth login`, `auth status`, `auth logout`, `account`,
  `wallets link` and `wallets unlink`.

  Signing in uses the OAuth 2.0 device authorization grant (RFC 8628): nothing
  is typed into the terminal, and it works over SSH. The token is kept in the
  system keychain on macOS and on Linux with `secret-tool`, and otherwise in a
  file readable by your user only. In CI, set `FOURMICA_TOKEN` to a token made
  in the dashboard under Settings → Developer.

  A session may do only what it was given: reading the account, listing,
  linking and, if asked for, removing wallets. Tokens made in the dashboard are
  read-only by default and expire after 30 days, 90 days or a year.

  An account session is separate from a wallet. It cannot move funds, and every
  command that worked without an account still does.

- fe6b3ba: The CLI now manages a wallet's collateral, pays for 402-protected URLs and
  settles clearing cycles, as well as scaffolding projects. It is rebuilt on
  [oclif](https://oclif.io).

  ```bash
  4mica wallets create
  4mica deposit 5 --asset USDC
  4mica balance
  4mica fetch https://api.example.com/report
  4mica withdraw 5 --asset USDC
  ```

  New commands: `fetch`, `cycles` (`checkpoint`, `pay`, `claim`), `payments`,
  `guarantees verify`, `wallets` (`create`, `import`, `use`, `remove`), `whoami`, `balance`, `deposit`, `withdraw`, `withdrawals`
  (`request`, `finalize`, `cancel`), `networks`, `tokens`, `status` and `config`
  (`get`, `set`, `unset`) and `help`.

  The wallet key comes from a key file (`--key-file <path>`, or
  `4mica config set key-file <path>`; `-` reads stdin), from a `.env` file in
  the current directory, or from an exported `FOURMICA_WALLET_PRIVATE_KEY`. No
  flag takes the key itself.

  `deposit`, the `withdrawals` actions and the `cycles` actions show what they
  will sign (token and its address, base units, gas, contract) and ask first;
  `--yes` skips the question and `--dry-run` (`-n`) checks that the command
  would work and sends nothing. With no network named, the CLI uses the
  `base-sepolia` testnet; mainnet has to be asked for, and on mainnet, or a
  core given by URL that is not on this machine, the confirmation wants the
  network's name typed. `fetch` pays without asking, within `--max`; where
  funds may be real it needs `--max` or `--yes`.

  Once a transaction or payment has left, a failure or Ctrl-C is reported as
  `OUTCOME_UNKNOWN`, with the transaction hash and where to check, and never
  as "try again". That includes a transaction the wallet sent itself whose
  answer from the chain's node was lost.

  Every command takes `--json`, `--quiet`, `--no-input` and `--debug`, writes
  its result to stdout and everything else to stderr, and reports every error
  with a code; under `--json` each failure is one JSON document on stdout.
  JSON field names are camelCase and an amount never carries its unit
  (`"amount": "2.5"`, `"asset": "USDC"`, `"amountRaw": "2500000"`); the package
  ships an `oclif.manifest.json` describing every command and flag.
  Requests time out after 30 seconds without an answer, or without more of one
  (`--request-timeout`), and go through `HTTPS_PROXY`/`HTTP_PROXY`. Exit codes
  are 1 for a failed operation, 2 for a usage error, 3 for a configuration
  error and 130 for a cancel. `4mica autocomplete` sets up shell completion.

  Scaffolded projects go live by configuration instead of a code edit: a seller
  when its `.env` sets `PAY_TO`, a buyer when it sets
  `FOURMICA_WALLET_PRIVATE_KEY`. They now load `.env` themselves; before, the
  file the READMEs told you to create was never read. Buyer templates pay
  through `@4mica/sdk`.

  **Changed**

  - Scaffolding is `4mica init`. `4mica` with no command still starts it in a
    terminal, and init's flags with no command (`4mica --yes`) still scaffold,
    each with a notice that 0.5.0 prints help instead; without a terminal a
    bare `4mica` prints help now. A directory with no command
    (`4mica my-app --no-install`) no longer scaffolds: an unknown word is an
    unknown command, exit 2. Use `npx @4mica/cli init my-app`.
  - `init` takes `--template <id>` in place of `--type`, `--role` and
    `--framework`. The three old flags still work and print a deprecation
    warning.
  - `init` ends with a checklist of what a real payment still needs, in place
    of the "next steps" note; with `--json` it is `nextSteps`.
  - `init` no longer starts the project unless asked: it asks in a terminal, and
    elsewhere starts it only with `--run`. Previously `--yes` turned starting
    off without saying so.
  - `init` without a terminal no longer reaches a prompt. It needs `--template`
    (or `--yes`) and fails with exit code 2 otherwise.
  - Cancelling `init` at a prompt exits 130, not 0. Answering no to "from
    scratch?" still exits 0.
  - The package manager's install no longer sees an exported
    `FOURMICA_WALLET_PRIVATE_KEY`, and a failed install says how to finish.
  - `dashboard` opens the hosted dashboard at app.4mica.io. `dashboard --local`
    starts the dev server from a checkout of the monorepo, which is what
    `dashboard` did before; outside the monorepo it printed a notice and exited 0.

- fac2a02: **`4mica payments` lists what core records now.** It read core's deprecated
  list of payments, which nothing adds to any more. It now lists the guarantees
  the wallet was paid with in one cycle: the open cycle of `--asset`, or the one
  `--cycle` names. Each line has the payer, the amount in the asset, its
  settlement status, when it was signed and its request id. `--limit` and
  `--after` page through a cycle; `--json` prints `{ cycle, cycleId,
guarantees, nextCursor }`. `--state` is gone: the statuses are now core's
  (`SETTLED`, `FINALIZED_PAYABLE`, …).

  **`4mica cycles positions` lists the closed cycles to settle**: each asset
  and cycle this wallet owes or is owed in, with the amount, both deadlines and
  the cycle id that `cycles pay` and `cycles claim` take. The help of those
  commands pointed at `4mica cycles`, which shows only the open cycle.

  **`cycles checkpoint --cycle 0x…:<start>` works.** The text id it showed in
  its own example was sent to core as is, and the SDK refused it as not a
  32-byte id. It is now turned into the cycle's on-chain id first; the 32-byte
  id a `CHECKPOINT_REQUIRED` refusal names still works. `cycles pay` and
  `cycles claim` refuse a 32-byte id before connecting, since core finds what to
  pay by the text id only. Text ids are taken in any case and sent in core's
  lowercase, and are refused unless the asset is 40 hex digits and the start a
  plain unix time.

### Patch Changes

- e6a3302: The `buyer-express` and `agent-buyer-node` templates pay on Base Sepolia unless
  `FOURMICA_NETWORK` or `FOURMICA_RPC_URL` says otherwise. `@4mica/sdk` now
  defaults to Base mainnet, so a project scaffolded from either template would
  otherwise have moved real funds on its first live run.
- Updated dependencies [6e02c2d]
- Updated dependencies [d401de7]
- Updated dependencies [e6a3302]
- Updated dependencies [e6a3302]
- Updated dependencies [f13fffc]
- Updated dependencies [6e02c2d]
- Updated dependencies [fac2a02]
- Updated dependencies [e6a3302]
- Updated dependencies [6e02c2d]
- Updated dependencies [c60bf35]
- Updated dependencies [fac2a02]
  - @4mica/sdk@2.1.0

## 0.3.0

### Minor Changes

- bcc328f: The seller and buyer templates come in Express only, and the sellers charge
  through `@4mica/x402`'s Express middleware. The Hono and Next templates are
  removed, so `--framework` accepts only `express`. Templates speak x402 v2: the
  requirements arrive in `PAYMENT-REQUIRED` and the payment goes in
  `PAYMENT-SIGNATURE`.
- 4fde3fd: Add the `@4mica/cli` (`4mica`) command-line tool: scaffold a trading agent,
  paywalled seller API, or buyer client (Express / Hono / Next) from beautiful
  interactive prompts, install and run it, and launch the local dashboard with
  `4mica dashboard`.

## 0.3.0-alpha.0

### Minor Changes

- 4fde3fd: Add the `@4mica/cli` (`4mica`) command-line tool: scaffold a trading agent,
  paywalled seller API, or buyer client (Express / Hono / Next) from beautiful
  interactive prompts, install and run it, and launch the local dashboard with
  `4mica dashboard`.

## 0.2.0

### Minor Changes

- 4fde3fd: Add the `@4mica/cli` (`4mica`) command-line tool: scaffold a trading agent,
  paywalled seller API, or buyer client (Express / Hono / Next) from beautiful
  interactive prompts, install and run it, and launch the local dashboard with
  `4mica dashboard`.
