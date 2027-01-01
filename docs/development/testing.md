# Testing

The plugin ships no runtime dependency, so the suite runs on the development tooling that `npm ci` installs.

| Command | Covers |
|---|---|
| `npm run lint` | Biome over the repository; warnings are allowed, errors are not. |
| `npm run typecheck` | TypeScript with no emit. |
| `npm run test` | Vitest: the unit suite, the conformance recorder and the host test. |
| `npm run test:pack` | Packs the tarball, installs it and loads the server entry. |
| `npm run bundle` | esbuild writes the committed `dist/index.js`. |
| `npm run fixtures` | Records the provider fixture and redacts it with `plugin-kit record`. |
| `npm run docs` | Regenerates the manifest-driven doc sections. |
| `npx plugin-kit check` | T0 and T1, the declaration, accounts, sources, bus, plans, docs and forbidden patterns. |

`npm run check` is the gate CI runs: lint, typecheck, bundle, the unit, conformance and host suites, `plugin-kit check`
and the pack test.

## The suites

- `test/unit/` covers the handlers, the ledger, accounts, options, plans, cost and the error mapping, with the in-memory
  fakes in `test/fakes/`.
- `test/conformance/` records a fixture from the host and checks it against the contract. A plain `npm test` asserts the
  committed `fixtures/conformance.json` still matches; `npm run fixtures` writes a new one.
- `test/host/` loads the built bundle in the real 2.6.7 host, including an `events_list` page over its RPC door.
- `test/pack/` proves the tarball packs the exact prebuilt `dist/` unchanged, installs, and its entry loads.
- `test/unit/auth-grants-isolation.test.ts` drives the real sign-in method, auth port, handlers and register with a
  recording local fetch and host credential store: the form shows requested rights before connection, a strict subset
  grant is the only right shown and enforced after connection, a refresh into a narrower grant replaces it, a refresh
  naming another account is refused with `ACCOUNT_MISMATCH`, a changed or missing account cannot commit the original
  account's plan, and one alias never falls through to its sibling.
- `test/unit/stateful-synthetic-provider.test.ts` runs a durable synthetic provider, file ledger and plan journal
  across a restart through the handler table and register: create, run, cancel and upload are counted once, an approved
  plan replays after restart with no extra effect, a fresh plan stays distinguishable, a declined job or upload has no
  effect, and the event cursor resumes across a page boundary, overlapping new events and a restart.
- `test/conformance/colab-fixture-reference.ts` is the independent public reference module with synthetic `work`,
  `personal` and `ent` accounts, positive inputs and explicit before/after `expectedEffects` for all nine action
  preview/commit pairs, all eight declared MCP tools (all read-only, so there are no raw MCP mutations), a deterministic
  ask answer and validating HTTP and MCP adapters. Its complete reference is deeply frozen before any factory receives
  it. The HTTP adapter derives effects from the actual method, target, payload, state and destination, preserves caller
  values and rejects foreign hosts and projects, wrong aliases, malformed payloads and non-string runtime-spec values.
  MCP reads validate foreign projects and known operations instead of reporting a nonexistent operation completed.
  `test/conformance/synthetic-fixture.ts` builds the trusted programmatic `syntheticProviderFixture` from that
  reference, passes the matching callbacks to the caller's factory and checks that the returned public fixture has the
  exact frozen own data descriptors and values (allowing only the newer-kit empty `options` and `mcpStatus` defaults)
  before returning it. `test/conformance/synthetic-fixture.test.ts` checks the fixture and frozen reference identity
  through the public surface, loads disposable clean and instrumented copies of the pinned contract distribution to
  verify the caller's matching trust verifier and observe the real retained hidden adapters and tool declarations,
  exercises public and hidden substitutions, drives the real Vertex and Colab clients over the adapter and covers
  wrong-answer, malformed, foreign-project, array-valued runtime-spec and personal-read controls.
- `test/conformance/synthetic-fixture-callbacks.test.ts` drives the real handler table, dynamic accounts controller and
  contract register over a durable fixture world for every one of the nine plan/commit pairs with a fresh evaluated
  permission callback on every ask and one shared ordered approval and provider-dispatch trace: preview writes nothing,
  an explicit permission decline makes no provider attempt, an approved commit occurs only after its approval and
  matches its exact payload and complete before/after state, every preview and commit reply matches its complete
  independent expected object in `test/support/colab-fixture-replies.ts`, and replay with a declined or allowed ask and
  replay after restart change nothing. It records every provider attempt at entry including silent execution, runtime
  reads, mkdir, refused missing-target and unknown-alias calls, proves one uncertain provider outcome and its
  `PLAN_USED` replay across restart, validates notebook and download writes at the real file system boundary with the
  actual write payloads from `writeFile`, file-handle `writeFile` and file-handle `write` including failed and duplicate
  attempts with complete expected trees, observes the local account from the actual handler call, snapshots before and
  after every dynamic account outcome and reopen with full actual server registrations, integration bindings, profiles
  and listings, and proves two nonempty `colab.runs` pages with distinct cursors, wrong owner and alias refusals, an
  exact drained terminal reply across another restart, a late arrival outside the original time floor and no lost
  identifiers.
- `test/host/synthetic-fixture.test.ts` packs the tarball, byte-checks the extracted `dist/index.js` against the
  repository bundle, and loads the extracted entry on the real OpenCode 2.6.7 SDK host in an isolated child with a
  queued `resume: false` activation and an offline fetch. It proves one real local `plan_edit`/`edit` callback pair,
  undeclared-input refusal, replay and unknown-plan refusal through the SDK RPC door, with observed empty session
  messages and zero inference fetches. The pinned plugin-contract v0.8.3 conformance worker is not run: that host lacks
  Colab sign-in scope metadata for the plugin's interactive credential check, a local filesystem or kernel WebSocket
  adapter for local actions, and a provider-effect interface for dynamic account add and remove. Generic
  `runConformance` and `t1` evidence for those paths remains outstanding until a supported contract host adds them.
- `scripts/check-presentation.mjs` checks the packed neutral and alternate-brand screens, including requested rights
  before connection, granted subset rights and the verified account after connection, and failed other-account view.
- `test/host/installed-candidate.test.ts` packs the candidate package, extracts the tarball, resolves its default
  `./server` export and runs it on the real OpenCode 2.6.7 host with synthetic credentials and an offline token
  endpoint. It proves an installed strict subset refresh keeps its rotated narrower grant, a different or expired
  account cannot commit or substitute, and no unintended provider call is made. The screen assertions are cited from
  `scripts/check-presentation.mjs` and `test/unit/auth-grants-isolation.test.ts`; replay and restart evidence remains in
  `test/unit/stateful-synthetic-provider.test.ts` and `test/unit/grants.test.ts`.

## Before a pull request

```sh
npm ci --ignore-scripts
npm run check
python3 -m venv .venv
.venv/bin/pip install -r docs/requirements.txt
.venv/bin/mkdocs build --strict
```

The first `npm run check` builds `dist/`; run `npm run bundle` and commit the result with a source change, because CI
fails when the committed bundle drifts. The docs site builds with the pinned `docs/requirements.txt` and `--strict`, so a
page missing from `nav` or a broken internal link fails the build.

## Synthetic provider evidence

The account, rights, isolation, confirmation, replay and cursor regressions use only synthetic accounts, local
credentials, the durable synthetic provider and temporary ledgers and journals. No live Google account, runtime, job or
compute is used in routine CI. The old #69 report was recorded on `@we-the-rebel-alliance/colab-plugin` v0.0.9; the
changed candidate package proved in the installed host test is v0.0.10, with `@opencode/plugin` 2.6.7 and
`@we-the-rebel-alliance/plugin-contract` 0.8.3.

| Surface | Probe or behaviour | Evidence |
|---|---|---|
| Installed candidate package | Extracted v0.0.10 tarball, default `./server` entry on OpenCode 2.6.7: rotated narrower grant, different/expired account, zero unintended provider calls | `test/host/installed-candidate.test.ts` |
| Requested rights | Sign-in form lists every requested scope before connection | `test/unit/auth-form.test.ts`, `test/unit/auth-grants-isolation.test.ts` |
| Confirmed rights | Strict subset grant shown and enforced locally; refresh subset replaces display | `test/unit/auth-grants-isolation.test.ts`, `test/unit/auth-token.test.ts` |
| Presentation screens | Neutral and alternate brand show requested access, then only granted access and verified account | `scripts/check-presentation.mjs`, `test/unit/auth-grants-isolation.test.ts` |
| Account substitution | Different account and missing original account refuse plan commit with `ACCOUNT_MISMATCH`, no effect | `test/unit/auth-grants-isolation.test.ts` |
| Alias isolation | Expired work alias refused; sibling personal alias keeps its own credential | `test/unit/auth-grants-isolation.test.ts`, `test/unit/accounts-list-revoke.test.ts` |
| Denied effects | Declined job and upload plans submit no job and write no file | `test/unit/stateful-synthetic-provider.test.ts` |
| Approved counted effects | Permitted create, run, cancel and upload on the synthetic backend | `test/unit/stateful-synthetic-provider.test.ts` |
| Replay after restart | Each accepted plan replays from the durable journal with no extra effect | `test/unit/stateful-synthetic-provider.test.ts`, `test/unit/grants.test.ts` |
| RPC confirmation | Denied, granted and replayed RPC commits refuse before dispatch | `test/unit/grants.test.ts`, `test/unit/setup.test.ts` |
| Cursor persistence | `colab.runs` resumes across a page boundary, overlapping events and restart; wrong owner and alias refused | `test/unit/stateful-synthetic-provider.test.ts`, `test/unit/sources.test.ts`, `test/conformance/synthetic-fixture-callbacks.test.ts` |
| Programmatic synthetic fixture | Nine action preview/commit pairs, eight read-only MCP tools, exact effects, state, payloads, immutable public descriptors, observed hidden adapters and substitutions, wrong-answer controls | `test/conformance/colab-fixture-reference.ts`, `test/conformance/synthetic-fixture.ts`, `test/conformance/synthetic-fixture.test.ts`, `test/support/kit-factory-graphs.ts` |
| Fixture callbacks | Real registered handlers, ordered approval and dispatch trace, decline, approval, replay and restart with no duplicate attempts, payload-checked filesystem boundary writes, dynamic account snapshots with full host registrations and integration bindings, terminal cursor continuation | `test/conformance/synthetic-fixture-callbacks.test.ts`, `test/support/colab-fixture-replies.ts`, `test/support/fs-boundary.ts`, `test/support/synthetic-fixture-world.ts` |
| Packed fixture host | Byte-checked tarball entry on OpenCode 2.6.7 with `resume: false` activation, offline fetch, SDK RPC `plan_edit`/`edit`, refusal and replay | `test/host/synthetic-fixture.test.ts` |
