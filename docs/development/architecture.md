# Architecture

The plugin is one `Plugin.define` in `src/index.ts`. It calls `assertHost`, loads the options, builds the provider,
registers the accounts, and calls the contract's `register` once with the handler table. The register wires all 46 methods
through the agent tool, Code Mode and RPC, generates the access rules, and owns input checks, account resolution, plan ids,
permissions and the bus. `src/grant.ts` wires the action-grant verifier from the host's published Ed25519 key and a
host-injected trusted single-use journal (the join to #230). Plugin-owned `ctx.storage` is never a grant ledger; with
no injected journal no grant verifier is wired, so a grant-bearing call is refused before dispatch while an explicit
user `ask` rule or `ask-changes` still confirms a write.

## Layers

| Layer | Files | Does |
| --- | --- | --- |
| Entry | `src/index.ts` | setup, accounts, register, commands, skills |
| Handlers | `src/handlers/` | one handler per method; no host API calls |
| Sources | `src/sources/` | the runs page, snapshot tables and usage record |
| Domain | `src/domain/` | operations, plan actions, error table, notebook shapes |
| Provider | `src/provider/` | Google APIs, the runtime protocol, Drive, GCS, Vertex, the ledger, cost |

`src/provider/` is the only directory that names a Google host or an API path. Handlers depend on the `Deps` interface in
`src/provider/index.ts`; a test supplies the in-memory fakes in `test/fakes/`.

## Data

- **Runs** are the plugin's own ledger under `$XDG_STATE_HOME/colab/ledger`: one JSON file per runtime and run, an
  append-only `events.jsonl`, one cross-process lock, pruned after `ledgerDays`. It never holds cell text, tokens or
  runtime URLs.
- **Cursors** are the contract's bound codec, keyed by `(colab, runs, account)`.
- **Plans** are kept locally by `register` in `opencode/plugin-data/colab/execution.sqlite` under `$XDG_DATA_HOME`
  (otherwise `~/.local/share`), readable only by that person's account, including across restarts. A plan can be
  committed for 15 minutes and commits once, as the account and method it was made for. A preview's content is deleted
  when its commit ends, or at the next preview, start or late commit after its 15 minutes; its ids, times and a
  successful commit's result stay for at least seven days, and an uncertain outcome stays without the content so nothing
  runs twice.
- **Snapshots** are built on read; nothing is cached. `colab.runs` is the cursor feed over the ledger; `colab.runtimes`,
  `colab.jobs`, `colab.schedules` and `colab.specs` are bounded tables; `colab.usage` is a record derived from the rich
  status read.

## OpenCode APIs

Only the public `@opencode/plugin` 2.6.7 context: `app`, `location`, `options`, `integration`, `agent`, `tool`, `rpc`,
`permission`, `command`, `session`, `skill` and `storage`. Grant single-use lives in the host's trusted journal, not in
plugin-owned storage, and the package carries no own retry loop for a committed action. The bundle leaves
`@opencode/plugin` external and inlines everything else.
