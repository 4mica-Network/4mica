# Contributing to 4Mica

Thanks for your interest in improving 4Mica! This guide covers how to set up the
repo and how to develop and test each part of it — the website, the SDK, the
`4mica` CLI, and the dashboard.

We want this project to feel good to contribute to: clear setup, small focused
pull requests, and respectful review.

## Code of Conduct

This project and everyone participating in it is governed by our
[Code of Conduct](./CODE_OF_CONDUCT.md). By participating, you are expected to
uphold it. Please report unacceptable behavior to
[engineering@4mica.io](mailto:engineering@4mica.io).

## Prerequisites

- **Node.js** 22 or newer.
- **pnpm** 10.28.2 or newer.

Enable pnpm with Corepack if needed:

```bash
corepack enable
corepack prepare pnpm@10.28.2 --activate
```

Install dependencies from the repo root:

```bash
pnpm install
```

## Repository structure

This is a pnpm + Turbo monorepo.

```txt
.
├── apps
│   ├── web                  # Next.js marketing + docs site (static export)
│   └── dashboard            # Vite + React dashboard (manage agents, txns, whitelist)
├── packages
│   ├── sdk                  # @4mica/sdk — universal x402 payment SDK
│   ├── cli                  # @4mica/cli — the `4mica` CLI: scaffolding and wallet commands
│   ├── ui                   # @4mica/ui — shared React component library
│   ├── tailwind-config      # Shared Tailwind v4 preset + tokens
│   ├── tsconfig             # Shared TypeScript configs
│   └── url                  # Shared routes/links helpers
├── examples                 # Runnable buyer/seller/agent demos (SDK test harness)
├── scripts                  # Workspace utility scripts
├── biome.json               # Lint + format configuration (source of truth)
├── pnpm-workspace.yaml       # Workspace packages + dependency catalog
└── turbo.json               # Turbo task pipeline
```

## Common commands

Run from the repo root (delegated to Turbo):

```bash
pnpm dev          # Start dev tasks across the workspace
pnpm build        # Build the workspace
pnpm lint         # Run Biome checks
pnpm lint:write   # Apply safe Biome fixes
pnpm typecheck    # Run TypeScript checks
pnpm test         # Run tests
pnpm clean        # Clean generated files and root node_modules
```

Scope any command to a single package with `--filter`:

```bash
pnpm --filter @4mica/cli build
pnpm --filter @4mica/dashboard dev
pnpm --filter @4mica/sdk test
```

## Developing the SDK

The `examples/` apps double as the SDK's local test harness — edit
`packages/sdk` and watch the change flow into a running example.
`turbo`'s `...` selector runs a package **plus its dependencies**:

```bash
# Build once so dist/ exists, then start every watcher in the dep graph
pnpm turbo build --filter=@4mica/example-seller-express...
pnpm turbo dev   --filter=@4mica/example-seller-express...

# In another terminal, fire the buyer to exercise your change
pnpm --filter @4mica/example-buyer start
```

See [examples/README.md](./examples/README.md) for the setup each example needs.

## Developing & testing the CLI (`@4mica/cli`)

Build it, then run the compiled binary:

```bash
pnpm --filter @4mica/cli build
node packages/cli/bin/run.js --help        # lists the commands
node packages/cli/bin/run.js init          # interactive prompt flow
node packages/cli/bin/run.js deposit --help
```

Or link it globally so you can use the real `4mica` command:

```bash
cd packages/cli && pnpm link --global
4mica init                                  # interactive
4mica init my-app --template seller-express --yes --no-install
# later: pnpm uninstall --global @4mica/cli
```

The CLI is built on [oclif](https://oclif.io). Each file under
`src/commands` is one command, and a folder is a topic
(`src/commands/withdrawals/request.ts` is `4mica withdrawals request`).
Commands that talk to a network extend `NetworkCommand`; they import
`@4mica/sdk` inside `run()`, so `--help` and `init` never load viem.

If you change CLI source, rebuild (`pnpm --filter @4mica/cli build`). The build
regenerates `snapshot.json` (the frozen catalog + `@4mica/*` versions used to
rewrite scaffolded dependencies) via a `prebuild` step.

### The CLI's tests

`pnpm --filter @4mica/cli test` builds and runs everything that needs no
network. Three kinds of test live under `packages/cli/src`:

- `*.test.ts` beside a command runs it in-process with the SDK session
  mocked (`src/test/run.ts`).
- `cli.contract.test.ts` and `money.contract.test.ts` spawn the built binary
  (`src/test/spawn.ts`): exit codes, streams, one JSON document under
  `--json`, and a self-funded deposit against a stand-in core and chain node.
- `pinJson(...)` (`src/test/shape.ts`) snapshots the field names and types of
  a command's `--json` output. A command with `--json` and no pin fails the
  contract test. When a change to the fields is intended, update the
  snapshots with `pnpm --filter @4mica/cli exec vitest run -u` and say so in
  the changeset: the fields are part of the CLI's interface.

`pnpm --filter @4mica/cli test:e2e` is separate, and is not run by the
pre-commit hook: it drives the binary against a real core and a local chain
(deposit, balance, withdrawal request and cancel). Start a stack first, for
example `make dev-up` in a checkout of `4mica-core`, which serves core on
`:3000` over anvil. `E2E_CORE_URL`, `E2E_ASSET` and `E2E_KEY_FILE` point it
elsewhere; without a core it skips, and `E2E_STRICT=1` makes that a failure.
Only run it where the funds are not real.

`oclif.manifest.json` is written when the package is packed (`prepack`) and
removed afterwards. Do not commit one or leave one in the checkout: oclif
reads it in place of the command files, so a stale one hides your changes.

### Testing a scaffolded project end-to-end

A **standalone** scaffold rewrites deps to published semver (`^1.3.0`), so
install those standalone projects only after a release — for local testing,
scaffold **inside the repo** so `workspace:*` links the local packages:

```bash
# Seller (terminal 1)
node packages/cli/bin/run.js init examples/tmp-seller \
  --template seller-express --no-install
pnpm install
pnpm --filter tmp-seller dev

# Buyer (terminal 2)
node packages/cli/bin/run.js init examples/tmp-buyer \
  --template buyer-express --no-install
pnpm install
pnpm --filter tmp-buyer start
```

You should see the x402 handshake: `402 → sign X-PAYMENT → 200 🔓 premium
market data unlocked`. Clean up afterwards by deleting the `examples/tmp-*`
folders and running `pnpm install` again.

## Developing & testing the dashboard (`@4mica/dashboard`)

```bash
pnpm --filter @4mica/dashboard dev          # → http://localhost:4173
# or, via the CLI:
node packages/cli/bin/run.js dashboard --local
```

The dashboard runs in **Sandbox mode** on in-memory mock data (no backend
required) — a full page reload resets the data. Click-through checklist:

- **Agents** → *Add agent* (fill the form); it appears in the list **and** in
  Whitelist (blocked by default). *Remove* an agent.
- **Agent profile** (click a name) → *Publish* / *Unpublish* toggles the badge.
- **Transactions** → stat tiles + table.
- **Whitelist** → *Allow* / *Block* flips the agent's `suspended` state.

## Quality gates

Before opening a pull request, run:

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Biome is the single source of truth for linting and formatting (80-char width,
sorted `className`/`cn()` classes). The Husky pre-commit hook runs `pnpm lint`
and `pnpm test`, so both must pass to commit. For editor setup, see the
[Biome Editor Setup](./README.md#biome-editor-setup) section in the README.

## Changesets & releases

Every pull request into `dev` that changes shipped code in a published package
needs a changeset, and CI fails one without it. The published packages are the
SDKs (TypeScript, Python, Rust), `@4mica/x402` and its Python twin, the CLI and
the facilitator image.

```bash
pnpm changeset          # pick the packages and the bump, write the changelog line
pnpm changeset --empty  # the change ships nothing
```

- Each package versions **independently**.
- Tests, docs and manifests do not count as shipped code; the exact paths are
  in `packages/release/src/targets.ts`.
- Releasing is `pnpm version-packages` in a pull request into `dev`, a
  promotion, then the Release workflow; see
  [`packages/release/README.md`](./packages/release/README.md).

## Pull requests

1. Fork the repository (or branch, if you have write access).
2. Create a focused feature branch:

   ```bash
   git checkout -b feat/your-change
   ```

3. Make your change and add a changeset if it changes a published package.
4. Run the quality gates above.
5. Open a pull request with a concise description, screenshots for UI changes,
   and any environment/deployment notes.

Good first contributions include documentation fixes, new SDK examples,
accessibility improvements, test coverage, and small UI polish.
