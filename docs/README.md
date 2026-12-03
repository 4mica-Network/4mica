# 4Mica docs

The source of the 4Mica developer documentation, published at [docs.4mica.io](https://docs.4mica.io). The site is built with [Mintlify](https://mintlify.com): pages are MDX files with YAML frontmatter, and `docs.json` holds the navigation and site settings.

## Preview locally

Install the [Mintlify CLI](https://www.npmjs.com/package/mint) and run it from this folder, where `docs.json` lives:

```bash
npm i -g mint
mint dev
```

The preview runs at `http://localhost:3000`. `mint broken-links` checks internal links.

## Layout

| Folder | What it holds |
| --- | --- |
| `getting-started/` | Introduction, quickstart, supported networks, test tokens. |
| `quick-start/` | One page per framework or language. |
| `background/`, `core-concepts/` | How the protocol works. |
| `buyer/`, `seller/` | Guides for each side of a payment. |
| `sdks/` | TypeScript, Python, Rust, and CLI reference. |
| `api-reference/` | The core and facilitator HTTP APIs. |
| `webhooks/` | Webhook events and security. |
| `support/`, `updates/` | FAQs and the changelog. |
| `assets/`, `logo/` | Images. |

A page appears in the sidebar only when `docs.json` lists it under `navigation`. When you move or delete a page, add an entry under `redirects` in `docs.json` so existing links keep working.

`LOCAL_STACK.md` describes how to run core, the facilitator, and a local chain to test against. `AGENTS.md` holds instructions for AI coding tools that edit these docs.

## Writing

- Name the network in every code sample. The SDKs default to Base mainnet.
- Take behaviour from the source, not from another page.
- Use the same words for the same things: "4Mica core", "guarantee receipt", "settlement cycle", "grace period", "4Mica dashboard".
