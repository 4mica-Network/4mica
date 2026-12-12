# Changesets

This folder is managed by [Changesets](https://github.com/changesets/changesets). It versions
every package this repository publishes: `@4mica/sdk`, `@4mica/cli` and `@4mica/x402` on npm,
`sdk-4mica` and `4mica-x402` on PyPI (`@4mica/sdk-python`, `@4mica/x402-python`), `sdk-4mica` on
crates.io (`@4mica/sdk-rust`) and the facilitator image (`@4mica/facilitator`).

## Adding a changeset

Every pull request into `dev` that changes shipped code needs one; CI checks it:

```bash
pnpm changeset          # pick the packages and the bump, write the changelog line
pnpm changeset --empty  # the change ships nothing
```

## Releasing

`pnpm version-packages` in a pull request into `dev` turns the changesets into versions and
changelogs, then promote `dev` and run the Release workflow on `main`. The whole flow is in
[`packages/release/README.md`](../packages/release/README.md).
