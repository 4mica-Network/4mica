---
"@4mica/cli": major
---

Projects are removed from the platform, so the CLI no longer has them.
`4mica projects` and `4mica projects use`, the `--project` flag and
`FOURMICA_PROJECT` are gone, and requests no longer send `X-Project-Id`.
An organization's agents, APIs, keys and webhooks are kept apart only by
environment now, chosen with `--env` or `4mica env use`. A project saved in
the config file by an earlier version is ignored, and dropped the next time
the context is saved. `auth status` and `--json` output no longer include a
`project` entry.
