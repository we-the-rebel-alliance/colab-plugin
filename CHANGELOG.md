# Changelog

## 0.0.3 (2026-12-07)

The first release above the `v0.0.0` wave, cut from the merged wave work.

- The package resets to `0.0.3`, so the release tag sits above the `v0.0.2` line while the wave work, which landed
  on `0.0.0`, publishes for the first time.
- 39 methods: 30 read, including 8 pass-through reads, 7 write, 1 export and 1 delete. Every change is planned before it
  commits: `plan_write` and `plan_delete` preview a runtime, job, schedule or Drive change, and the seven
  `plan_<tool>` methods preview `edit`, `run`, `cancel`, `upload`, `download`, `pause` and `cleanup`; each commit takes
  exactly the plan the register minted.
- `capabilities.actions` declares nine actions, each bound one-to-one with its commit method and carrying a titled input
  schema, so a host can preview and commit every action under a host-signed action grant.
- The plugin wires the grant verifier from the host's published Ed25519 key and `ctx.storage`, which keeps every spent
  `jti` once and durably; with no key published a permission ask still confirms an RPC write, and a grant-bearing call is
  refused.
- `colab.runs` is an events source over the plugin's own ledger and `colab.runtimes` a table snapshot; `changed` is
  emitted after every successful non-read method and every commit.
- Accounts are one OpenCode integration per alias, and `status` is the contract's strict answer. Colab Enterprise reads
  come from Google's Agent Platform MCP server, and the plugin keeps its own plans, cost view and two sources because
  the server offers no preview, cost or cursor.
- The package ships its bundle in `dist/` and has no install lifecycle script, so it installs as a git dependency. A tag
  `v<package.json version>` on a master commit whose CI passed creates the GitHub Release through the organisation's
  reusable plugin release workflow, with bare-filename `SHA256SUMS`; nothing publishes to npm.
- The documentation site carries OpenMono and Inter from `docs/fonts/`, pinned by SHA-256, and asks no font host.
- The contract pin moves to `plugin-contract` v0.4.1, commit `ae5b758c92cc6652d8738ce130b766026cfbbabd`, over
  `git+https://`. It attaches the Standard Schema validator to RPC output schemas, so a page whose output carries a
  `pattern` answers on OpenCode 2.4.1 instead of failing with `rpc.invalid_output`; it removes the brand constant from
  the shipped sign-in page, and generated tables write `none` instead of a dash.

## 0.0.0 (2026-12-06)

The first release on the v0.0.0 line. The plugin exposes Google Colab notebooks, runtimes, execution, and Colab
Enterprise jobs and schedules through 39 methods: 30 read, including 8 pass-through reads, 7 write, 1 export and 1
delete. Every change is planned before it commits: `plan_write` and `plan_delete` preview a runtime, job, schedule or
Drive change, and the seven `plan_<tool>` methods preview `edit`, `run`, `cancel`, `upload`, `download`, `pause` and
`cleanup`; each commit takes exactly the plan the register minted. `capabilities.actions` declares nine actions, each
bound one-to-one with its commit method and carrying a titled input schema, so a host can preview and commit every
action under a host-signed action grant. The plugin wires the grant verifier from the host's published Ed25519 key and
`ctx.storage`, which keeps every spent `jti` once and durably; with no key published a permission ask still confirms an
RPC write, and a grant-bearing call is refused.

`colab.runs` is an events source over the plugin's own ledger and `colab.runtimes` a table snapshot; `changed` is
emitted after every successful non-read method and every commit. Accounts are one OpenCode integration per alias, and
`status` is the contract's strict answer. Colab Enterprise reads come from Google's Agent Platform MCP server, and the
plugin keeps its own plans, cost view and two sources because the server offers no preview, cost or cursor.

The package ships its bundle in `dist/` and has no install lifecycle script, so it installs as a git dependency. A tag
`v<package.json version>` on a master commit whose CI passed creates the GitHub Release through the organisation's
reusable plugin release workflow, with bare-filename `SHA256SUMS`; nothing publishes to npm. The documentation site
carries OpenMono and Inter from `docs/fonts/`, pinned by SHA-256, and asks no font host.

The contract pin moves to `plugin-contract` v0.4.1, commit `ae5b758c92cc6652d8738ce130b766026cfbbabd`, over
`git+https://`. It attaches the Standard Schema validator to RPC output schemas, so a page whose output carries a
`pattern` answers on OpenCode 2.4.1 instead of failing with `rpc.invalid_output`; it removes the brand constant from
the shipped sign-in page, and generated tables write `none` instead of an em dash.
