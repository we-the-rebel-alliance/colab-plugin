# Changelog

## 0.0.2 (2026-12-01)

The plugin adopts plugin-contract v0.1.1: the sign-in page is the contract's own, and an account that signs in, signs
out or newly needs a sign-in writes one event through the contract's envelope. Each release's `SHA256SUMS` names its
files by bare name, so `sha256sum -c SHA256SUMS` passes in a download folder. The lockfile resolves `cross-spawn` 7.1.2,
past GHSA-ghv9-86vm-4v8m.

## 0.0.1 (2026-12-01)

Colab Enterprise reads now come from Google's Agent Platform MCP server: the plugin registers the server once per
alias, puts the Google sign-in on the integration OpenCode gives that server, and passes its eight Enterprise reads
through as `mcp:` methods. A headless `adc` or `token` account has no MCP sign-in and keeps the plugin's own reads; the
plugin keeps its plans, cost view and two sources, because the server offers no preview, cost or cursor.

## 0.0.0 (2026-11-25)

The first release on plugin-contract v0. It exposes Google Colab notebooks, runtimes, execution, and Colab Enterprise
jobs and schedules through 24 methods: 15 read, 7 write, 1 export and 1 delete. `colab.runs` is an events source over the
plugin's own ledger and `colab.runtimes` a table snapshot; `changed` is emitted after every successful non-read method and every commit. Accounts
are one OpenCode integration per alias, every change is a plan and commit where the product previews it, and `status`
is the contract's strict answer.

The package ships its bundle in `dist/` and has no install lifecycle script, so it installs as a git dependency.
