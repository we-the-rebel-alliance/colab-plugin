# Changelog

## 0.0.0 (2026-12-06)

The first release on the v0.0.0 line. The plugin exposes Google Colab notebooks, runtimes, execution, and Colab
Enterprise jobs and schedules through 32 methods: 23 read, including 8 pass-through reads, 7 write, 1 export and 1
delete. Two read methods plan every change before it commits: `plan_write` and `plan_delete` preview a change, and
`write` and `delete` commit exactly the plan the register minted. `capabilities.actions` declares `colab.write` and
`colab.delete`, each a discriminated one-of over its plan actions, with a titled input schema, so a host can preview
and commit every plan action under a host-signed action grant.

`colab.runs` is an events source over the plugin's own ledger and `colab.runtimes` a table snapshot; `changed` is
emitted after every successful non-read method and every commit. Accounts are one OpenCode integration per alias, and
`status` is the contract's strict answer. Colab Enterprise reads come from Google's Agent Platform MCP server, and the
plugin keeps its own plans, cost view and two sources because the server offers no preview, cost or cursor.

The package ships its bundle in `dist/` and has no install lifecycle script, so it installs as a git dependency. A tag
`v<package.json version>` on a master commit whose CI passed creates the GitHub Release through the organisation's
reusable plugin release workflow, with bare-filename `SHA256SUMS`; nothing publishes to npm. The documentation site
carries OpenMono and Inter from `docs/fonts/`, pinned by SHA-256, and asks no font host.
