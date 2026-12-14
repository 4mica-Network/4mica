# @4mica/release

Release tooling for the packages this repository publishes. Changesets decides
every version; this package carries those versions to the registries
Changesets does not know about, and tells the Release workflow what is still
unpublished.

| Package | Registry | Version lives in |
| --- | --- | --- |
| `@4mica/sdk` | npm | `packages/sdk/package.json` |
| `@4mica/cli` | npm | `packages/cli/package.json` |
| `@4mica/x402` | npm | `apps/facilitator/packages/typescript/x402/package.json` |
| `sdk-4mica` | PyPI | `packages/sdk-python/package.json` → `pyproject.toml` |
| `4mica-x402` | PyPI | `apps/facilitator/packages/python/x402/package.json` → `pyproject.toml` |
| `sdk-4mica` | crates.io | `packages/sdk-rust/package.json` → `Cargo.toml` |
| facilitator image | GHCR | `apps/facilitator/package.json` → `Cargo.toml` |

The four non-npm packages each have a `private` package.json that exists only
so Changesets can version them (`@4mica/sdk-python`, `@4mica/x402-python`,
`@4mica/sdk-rust`, `@4mica/facilitator`). It is never published. The list of
packages, and which of their paths count as shipped code, is
[`src/targets.ts`](src/targets.ts).

## Releasing

1. **Every pull request into dev** that changes shipped code (`src/` and the
   like, not tests or docs) adds a changeset: `pnpm changeset`, pick the
   packages and the bump, write the line that goes in the changelog. CI fails a
   pull request without one. When the change does not ship anything, say so
   with `pnpm changeset --empty`.
2. **To cut a release**, open a pull request into dev that runs
   `pnpm version-packages`. It needs `uv` and `cargo` on your machine. It:
   - bumps every version and writes every `CHANGELOG.md` (`changeset version`),
   - copies the new versions into `pyproject.toml` and `Cargo.toml` and
     refreshes `uv.lock` and `Cargo.lock` (`pnpm release:sync`),
   - regenerates `packages/cli/snapshot.json`.
3. **Promote dev to main.**
4. **Run the Release workflow** (Actions → Release → main). It publishes every
   package whose version is not on its registry yet, and tags each one
   `<package>@<version>`, for example `@4mica/sdk-python@2.2.0`. It refuses to
   run while `.changeset/` still holds changesets. When it fails partway, fix
   the cause and run it again: it skips what is already out.

Never edit a version by hand in `pyproject.toml` or `Cargo.toml` alone: the
test in `src/versions.test.ts` fails when one disagrees with its package.json.

## Commands

```bash
node packages/release/src/cli.ts sync [--no-lock]    # same as pnpm release:sync
node packages/release/src/cli.ts verify              # manifests match package.json
node packages/release/src/cli.ts no-pending          # no changesets left to version
node packages/release/src/cli.ts require-changesets <base>
node packages/release/src/cli.ts plan                # what the registries do not have yet
```

They run on plain Node 24 (type stripping), with no install, so the Release
workflow's first job needs no `pnpm install`.

## Registry setup (once, by an owner of each package)

Publishing uses trusted publishing: each registry accepts a short-lived
identity token from GitHub Actions for `4mica-Network/4mica`, workflow
`release.yml`. No registry token is stored in the repository.

- **npm**, for each of `@4mica/sdk`, `@4mica/cli` and `@4mica/x402`: package
  Settings → Trusted publisher → GitHub Actions, organization `4mica-Network`,
  repository `4mica`, workflow `release.yml`, environment `npm`.
- **PyPI**, for `sdk-4mica` and `4mica-x402`: project → Publishing → add a
  GitHub publisher, owner `4mica-Network`, repository `4mica`, workflow
  `release.yml`, environment `pypi`.
- **crates.io**, for `sdk-4mica`: crate Settings → Trusted Publishing → GitHub,
  owner `4mica-Network`, repository `4mica`, workflow `release.yml`,
  environment `crates-io`.
- **GitHub**: Settings → Environments → create `npm`, `pypi` and `crates-io`.
  Give each a required reviewer to make every publish wait for an approval.
