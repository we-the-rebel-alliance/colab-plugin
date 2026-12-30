# Changelog

## [0.0.10] - 2026-12-30

- **Canonical README:** replaces `## Reference` with `## Capabilities` and `## Errors` so the README carries the ten standard sections in order, and pins the install example to `#v0.0.10`.
- **Stale permission prose removed:** drops the inert `effect: "ask"` wording from skills, docs and the README to describe the allow-by-default contract policy under `options.access: "all"`, where `ask-changes` prompts every mutating call, `read-only` denies every mutating call and explicit user rules always apply.
- **Complete skills:** lists all six sources and all nine actions explicitly in `skills/colab/SKILL.md`.
- **CI pin:** pins `reusable-plugin-ci.yml` to `b05dc2ef3d171ecce412b4bae157f82f879744ac` and updates the CI documentation.
- **Release metadata:** updates `package.json`, `package-lock.json`, `fixtures/conformance.json`, docs, tests and `dist/index.js` to `0.0.10`.

## [0.0.9] - 2026-12-30

- **Contract `v0.8.3`:** moves to `plugin-contract` `v0.8.3`, commit `cccf84a31421717b335bde9f7d06bf86e5a863ec`, and rebuilds `dist/index.js`.
- **Allow-by-default permissions:** adopts the contract's permission policy under the default `options.access: "all"`: every non-denied method runs without a forced prompt, while a person's OpenCode `ask` or `deny` rules and a method's `effect: "deny"` always apply. `ask-changes` asks before every mutating call with `metadata: { required: true, input }` and no saved answer, and `read-only` refuses every mutating call.
- **Sources audit and new snapshots:** adds the `colab.jobs`, `colab.schedules`, `colab.specs` (`table`) and `colab.usage` (`record`) snapshot sources with `jobs_read`, `schedules_read`, `specs_read` and `usage_read`; extends `probe` to all six sources; and updates `changed` so `job.*` changes nudge `colab.jobs`. The audit confirms all mutating provider operations stay covered by the nine existing actions (admin `accounts_add` and `accounts_remove` remain account management, not actions), while `find`, `notebook`, `files` and `execution` stay parameterised and detail reads rather than snapshots.
- **Release metadata:** updates `package.json`, `package-lock.json`, `NOTICE`, `fixtures/conformance.json`, docs, skills and tests to plain `0.0.9` and rebuilds `dist/index.js`.

## 0.0.8 (2026-12-28)

- **Contract `v0.8.1`:** moves to `plugin-contract` `v0.8.1`, commit `ac7885054679c116c4df5633dfd6a258063fd324`.
- **Host connector-token broker mode (`colab`):** adds `mode: "broker"` using the host connector-token kind `"colab"`, automatic broker mode for unconfigured consumer accounts when a host broker is present, honest quiet status `"Your administrator has not set up Google Colab yet"` when unconfigured, `RATE_LIMITED` mapping on HTTP `429` or explicit rate-limit responses, and top-level `state: "error"` promotion when an account reports an error.
- **Limit what an added account may set:** adds a closed `capabilities.accounts.dynamicProfile` schema and runtime validation for `accounts_add` and stored dynamic profiles (`mode` limited to `"interactive"` or `"broker"`, `access` limited to `"read"` or `"write"` and bounded by the first configured account, `scopes` limited to a subset of the first configured account, rejecting URLs, templates, paths, and bare `host:port` values). Stored entries that fail validation are skipped and reported without being deleted from storage.
- **Dynamic account defaults:** dynamically added accounts default omitted `access` to `"read"` with `drive: false` (inheriting `drive` from the first configured account only when explicit `access: "write"` is allowed), and limit `scopes` to the first configured account.
- **Release metadata:** updates `package.json`, `package-lock.json`, `NOTICE`, `fixtures/conformance.json`, docs, and tests to `0.0.8`, and rebuilds `dist/index.js`.

## 0.0.0-beta.7 (2026-12-28)

- **Contract:** moves to `plugin-contract` v0.0.0-beta.7, commit `3a916c63e9f3696ad9be5793f2ce54d6eda71444`, and rebuilds `dist/index.js`.

## 0.0.0-beta.6 (2026-12-28)

- **Account owner consistency:** `colab.runs` (`events_list` and `probe`) now reports the signed-in account owner (`mailto:<email>` or `colab:account:<alias>`), matching `colab.runtimes` and `status`.
- **Conformance:** updates `fixtures/conformance.json` so `colab.runs`, `colab.runtimes`, `probe` and `status` share the verified account owner and records the verified `ownerSwap` refusal (`CURSOR_INVALID`).

## 0.0.0-beta.5 (2026-12-28)

- **Contract:** moves to `plugin-contract` v0.0.0-beta.6, commit `c8fbd1b6d9af4bdb8459ef82f6979051c16aed23`, and rebuilds `dist/index.js`.

## 0.0.0-beta.4 (2026-12-28)

- **Contract:** moves to `plugin-contract` v0.0.0-beta.5, commit `3081bcae078bbaa07cdee097e6dc96427004bce5`.
- **Dynamic accounts (`accounts_add` and `accounts_remove`):** switches integration registration to `createDynamicAccountsManager` when the host provides persistent storage, registers handlers with live `getAccounts` before calling `sync()`, declares `accounts_add` and `accounts_remove` on the primary `colab` RPC (`class: "admin"`, `effect: "ask"`, `accounts: "none"`) with strict outputs, syncs `options.accounts` and MCP integrations live without restarting, and removes only the named alias without disturbing siblings.
- **Quiet skills:** registers skills through `createQuietSurface` / `hasConnectedAccount`, gated by `createSkillsSync`, so skills remain unregistered until an account is connected.
- **Owner identity and cursor binding:** validates and normalises verified `mailto:` owners strictly via `mailtoOwner()`, binds `colab.runs` cursors with an owner-id SHA-256 digest (`o`), refuses mismatched or unbound `mailto:` cursors with `CURSOR_INVALID`, and records verified `ownerId` on plans so commits refuse owner swaps with `ACCOUNT_MISMATCH`.
- **Conformance and commands:** updates `fixtures/conformance.json` with `accounts.isolation` and `accounts.ownerSwap`, removes hardcoded `"default"` command fallbacks when no accounts are configured, and delegates `serverNameFor` to `accountName`.

## 0.0.0-beta.3 (2026-12-27)

- **Contract:** moves to `plugin-contract` v0.0.0-beta.3, commit `adf52f959f68bab604d8a28c457f7d60a1517986`.
- **Tests:** verifies the connection screen renders requested rights, then only verified granted rights, and rejects a mismatched account for both neutral and branded hosts.
- **Release workflow:** updates the pinned `reusable-plugin-release.yml` commit.

## 0.0.0-beta.2 (2026-12-27)

- **Sign-in instructions:** name `opencode mcp auth <server>` (`colab` for `default`, `colab-<alias>` otherwise), run in a terminal on the machine where OpenCode runs, and note that OpenCode's app does not list this sign-in because the server works without one. `status` names the command as its next step.
- **Headless accounts:** an account with `mode: "adc"` or `mode: "token"` is told to renew its credentials or its variable.

## 0.0.0-beta.1 (2026-12-27)

- **Contract:** moves to `plugin-contract` v0.0.0-beta.2, commit `e6eb2d0715665d27fbe5f921171c5de224d2c3bd`.
- **Stored plans:** document `opencode/plugin-data/colab/execution.sqlite`, what notebook code and outputs a plan or completed run holds, and retention under `plugin-contract` v0.0.0-beta.2.

## 0.0.0-beta (2026-12-27)

- **Contract:** moves to `plugin-contract` v0.0.0-beta.1, commit `db6f0b6c3d407022e0ec8527df9063589a33fc10`.

`v0.0.0-beta` is a beta release for OpenCode 2.6.7.

- **Beta baseline 2.6.7:** targets OpenCode `2.6.7` (`@opencode/client`, `@opencode/plugin` and `@opencode/sdk` pinned
  to `2.6.7`). An untested OpenCode release starts and reports untested status instead of being refused, and only a
  missing required host API is refused.
- **Manifest v2:** `capabilities.version` is 2 and the package version is `0.0.0-beta`.
- **Paid compute on stock OpenCode:** paid consumer `runtime.create` and `run` ask freshly on stock OpenCode with the contract's
  unknown-price bound (`runtime-hours` or `seconds`), never `usd_micros: 0`, and then dispatch. A hosted or
  signed-grant path stays strictly USD-bounded and refuses without an enforceable USD ceiling, and every configured
  option ceiling still refuses over-limit work.
- **Previews, release and schedules:** direct run, job and schedule previews show code cells up to 200 lines total
  with hidden-line counts and scan all lines for `shell`, `install`, `network` and `delete` flags. When `automation` is
  `off` (the default), `runtime.create` omits `lease` and `limit` and states that nothing releases the runtime
  automatically. A schedule's confirmation question carries the estimated total for all its runs, or says that the total is
  unknown when they cannot be counted; update and resume use the monthly estimate.
- **Metering:** mark the bundled Enterprise estimate table as explicitly unverified with no fabricated
  source URL or retrieval date; forbid retry advice on post-dispatch `KERNEL_DIED`, cancelled create, uncertain job
  create and failed schedule reconciliation; keep a durable schedule create reservation with no-retry guidance; pass the
  account region into commit repricing; and guard every registered description and namespace against length or newline
  overflow. Remove an unused test binding and clean punctuation and contractions from prose and generated output.
- **Operations, plans and cleanup:** declare explicit operations for `probe` and all eight pass-through `mcp:` methods, separate the
  `write` and `delete` operation sets, and add `drive.files.generateIds` to `plan_write` and `write`. Make
  `/colab-cleanup` report only (it releases nothing), and default `automation` to `off` so no background loop releases
  runtimes without an explicit choice. Replace the plugin-owned grant get-then-set store with a host-injected trusted
  journal; with no journal a grant-bearing call is refused before dispatch. Bind `plan_download` and its commit to the
  source revision and the exact existing target bytes, and make `plan_upload` verify and write the same bytes it
  hashed. Add real-decline and grant-replay dispatch-count tests, and pack the exact prebuilt `dist/` unchanged.
  Bind a missing GCS plan so it never writes a newly present object, re-read Drive metadata after download and bind
  both revision and bytes, release only cleanup runtimes the preview named, and bind upload file or folder kind.
- **Source classification:** declare `category: "work"` for both sources and mark `colab.runtimes` `private: true`, so
  both the run feed and runtime snapshot are personal to the account. Both declare the `bus` signal, backed by the
  existing `changed` emitter for their capability areas.
- **Truthful action metadata:** add titles, descriptions, `reversible: false` and combined `effects` to all nine
  actions, and title every rendered form field. `colab.write` and `colab.run` spend; `colab.delete` and
  `colab.cleanup` are irreversible; `colab.edit`, `colab.cancel`, `colab.upload`, `colab.download` and `colab.pause` are
  local. Uploading a file and pausing a schedule were previously labelled notify and spend; neither reaches a person or
  spends money. No action claims an undo action it does not have.
- **Skills, screens and docs:** skills describe the plan and commit pairs, effects, personal sources, account aliases
  and host-owned sign-in truthfully; the presentation sidecar stays v1 and neutral; generated docs, installation copy
  and the CI host pin follow the new host and version.
- **Tests:** add a synthetic MCP account and notebook runtime test for the `colab-work` alias server name, upload,
  run, cancel and wrong-account refusal, plus changed-target refusal for upload, run and cancel plans, and manifest v2
  classification and action-effect assertions. Local checks use the shared resource guard and the isolated fake
  runtime; no provider, real runtime, credential or `opencode` invocation is used.

## 0.0.7 (2026-12-20)

- Export `presentation.v1.json` and the SVG and PNG icons for neutral and branded hosts.
- Pin `plugin-contract` `v0.10.0`, commit `2b82d278d07186852382fba26b51f974f3529466`.
- Check the connection metadata and exported artwork in the packed plugin.
- Use the shared neutral callback page and confirm the account in the host after approval.

## 0.0.6 (2026-12-19)

- **OpenCode 2.6.4 and contract pin (`v0.9.0`):** upgrades `@opencode/plugin` and `@opencode/sdk` to `2.6.4`, sets `host.opencode` to `>=2.5.1 <2.7.0` (`tested: ["2.6.4", "2.5.1"]`), and pins `@we-the-rebel-alliance/plugin-contract` (`plugin-contract` v0.9.0) at commit `d4a0d0db5b48e06d883555ab9fb39ba94e6c692a` over `git+https://`.

## 0.0.5 (2026-12-14)

Moves the plugin to OpenCode 2.5.1 and plugin-contract v0.6.0, applies the repository standard in Decision 0058, and
carries the documentation and dead-code sweep that was waiting on the 0.0.4 line. No method, schema, source or action
changes, and no behaviour change other than the specific error codes named below.

- **Multi-account reconciliation & `plugin-contract` v0.8.0:** bumps `plugin-contract` to `v0.8.0` (`97fdf34a7deb0aebacf364b94174312a9ed41eff`), adds `accounts_list` (`accounts: "none"`) returning every configured alias with non-secret connection details and `active` state without mutating active credentials, and wires native per-alias OAuth `revoke` hooks plus disconnect event watching to clear only the revoked alias's cached token state (`GoogleAuth.revoke`).
- **OpenCode 2.5.1:** `@opencode/client`, `@opencode/plugin` and `@opencode/sdk` move from 2.4.5 to 2.5.1, and
  `capabilities.plugin.host.tested` names `2.5.1`. The host range becomes `>=2.4.5 <2.6.0`, so a 2.4.5 install still
  starts and a 2.6.0 host is `HOST_UNTESTED`. The host suites boot the real 2.5.1 host, and CI installs the pushed
  commit on 2.5.1.
- **plugin-contract v0.6.0:** the pin moves from `v0.5.0` to `v0.6.0`, commit
  `b3af392c48abf670a85706b13230af0db119d63e`, over `git+https://`. That release moves the host matrix to OpenCode
  2.5.1 with the 2.4.5 floor, adds the host-neutral `resourceToken(audience)` credential accessor and the host-asserted
  principal, refuses plugin-settable payer, org, plan, app and host telemetry fields, and makes a completed `planId`
  commit replay-safe.
- **Traced account events:** `status` passes the call's `traceparent` and `tracestate` to
  `createAccountTelemetry().record`, so an `account.*@1` record continues the host's trace instead of starting a root
  one.
- **Decision 0058:** `LICENSE` names `we-the-rebel-alliance` as the copyright holder, the README carries the managed
  header, `AGENTS.md` carries the managed `## Organisation baseline` block within its 120-line budget, and the
  organisation's `CODEOWNERS` and `actionlint.yaml` replace the local copies. `ci.yml` calls the reusable plugin CI and
  repository check at `master`, with `opencode-version: "2.5.1"` and the `repo-check` job in `ci.needs`; `release.yml`
  pins the reusable plugin release to `df619fa03ec7fcd69cf0c415170edc204c6418b9`.
- **Version:** `package.json`, `package-lock.json`, the bundle, the conformance fixture and every install pin in the
  README and the docs name 0.0.5.

- **Docs:** `docs/guides/enterprise.md` now names each Agent Platform MCP tool with the `mcp:` prefix the manifest
  declares, so the list matches `docs/accounts.md`; it was the one page that listed them bare. `docs/reference/errors.md`
  lists only codes the table defines, and `docs/guides/troubleshooting.md` describes the four sign-in codes the plugin
  now raises.
- **Dead docs and dead code:** every comment that pointed at `docs/auth.md`, `docs/errors.md` or `docs/v1-design.md`,
  all deleted in the v0 rebuild, now stands on its own. Removed, all unreferenced by a scan of `src/`, `test/` and
  `scripts/`: the unused `STATUS_COMMAND`, `SUPPORTED_HOST` and `TESTED_HOSTS` constants (the manifest's
  `capabilities.plugin.host` is the host declaration `assertHost` reads), `COLAB_DISCOVERY_REVISION` (the revision
  stays in the `discovery.ts` module comment), `integrationIDFor`, `machineRows`, `outputsHash`, `PROBE_CONFIG_DIR`,
  `PINNED_DISCOVERY_REVISION`, `PROXY_TOKEN_HEADER`, `GCLOUD_GCE_FILE`, `absolutePath`, `ENTERPRISE_NARROW_SCOPES` and
  the `Scope` type, the two unused `insideProject` helpers, the unused
  `resolveNotebookPath`/`assertNotebookPathSyntax`/`NotebookTarget` path pair, `AccountSignal`, `ReleasePorts`,
  `RUNS_ID` and `RUNTIMES_ID`, `reasonOf`, `chunksOf` (with its `createReadStream` import), `seconds` and the unused
  `UNVERIFIED` fake, and six unused test fakes (`SHARED`, `CLEAN_CALIBRATION_FIXTURE`, `FAKE_CREDENTIAL_FILES`,
  `inventedWith`, `RecordingSynthetic`, `RecordingAsserts`). Every unused import, local and parameter that
  `tsc --noUnusedLocals --noUnusedParameters` reports is gone, including four `_`-prefixed dead parameters. In `src/`,
  the `_` parameters that stay are the handler `_input` ones a signature fixes and `abandonJobCreate`'s `_account`,
  which keeps its place for sibling signature parity with `openJobCreate` and `confirmJobCreate`; in `test/`, the fakes
  keep `_` parameters where an `override` or an interface fixes the signature.
- **Stale internal pointers:** every comment that named a `src/` module at its old path (`src/ports.ts`,
  `src/deps.ts`, `src/ledger/store.ts`, `src/runtime/`, `src/enterprise/`, `src/notebooks/*` and the removed
  `src/stub.ts`) now names the real one, and a guard holds it.
- **Error codes:** the four sign-in codes `AUTH_CLIENT_INVALID`, `AUTH_REDIRECT_INVALID`, `AUTH_REDIRECT_MISMATCH` and
  `AUTH_WRITE_UNCONFIRMED` were defined and documented but the sign-in form raised `INPUT_INVALID` instead; it now
  raises them, so a person's message names what actually went wrong. `share` and `drive.share`, which the
  refused-actions table already named, now surface `ERRORS.SHARE_UNSUPPORTED`'s meaning and next step instead of the
  generic "never plans" text; the refusal keeps the contract's own code, `INPUT_INVALID`, as the mapping requires.
  Eight codes no raise site could reach are removed with their rows: `SKILLS_INVALID`, `NOT_RELEASED`,
  `EXECUTION_UNAVAILABLE`, `EDIT_UNAVAILABLE`, `RULES_NOT_ADDED`, `TOOLS_NOT_REGISTERED`, `STATUS_UNAVAILABLE` and
  `PLAN_CALLER_MISMATCH`.
- **Bundle:** `dist/index.js` is rebuilt: 836 571 bytes on 0.0.4 to 880 752 bytes here, the growth mostly the
  contract's v0.6.0 code.
- **Tests:** new cases in `test/unit/repository-style.test.ts`: no project file may name a `docs/` path that does not
  exist, scanning `README.md`, `AGENTS.md`, `CONTRIBUTING.md`, `docs/`, `src/` and `test/` (fails on master with
  fourteen dangling references); no comment in `src/`, `test/` or `scripts/` may name a `src/` or `scripts/` file or
  directory that does not exist (fails on master with eighteen findings across twelve files); every tool the prose
  pages name must be a declared `mcp:` method with its prefix (fails on master, where the names are bare); every code
  row in `docs/reference/errors.md` must be defined in the table; no page may name an OpenCode release the manifest does
  not test, checked by stripping a range such as `>=2.4.1 <2.5.0` first; and every install tag on every page must equal
  `package.json`'s version. In `test/unit/plans.test.ts` a refused action must answer the table's wording (fails on
  master), and in `test/unit/auth-register.test.ts` a Web client whose redirect does not match must answer
  `AUTH_REDIRECT_MISMATCH` (also fails on master).
## 0.0.4 (2026-12-08)

The OpenCode 2.4.5 baseline: the host API, the contract and the reusable workflows move up together, and no method,
schema, source or action changes.

- **Contract:** pinned to `plugin-contract` v0.4.3, commit `a1c2ddc6f4337d061285081cb70a884ce8891f90`. This release is
  built and tested against OpenCode 2.4.5 and adds `AutomationApi.run` and the `share_preview` read class; the manifest
  is unchanged.
- **Host:** tested on OpenCode 2.4.5, inside the unchanged `>=2.4.1 <2.5.0` range. The dev dependencies
  `@opencode/plugin`, `@opencode/sdk` and `@opencode/client` pin 2.4.5, and the pack test runs the real 2.4.5 CLI.
- **CI:** the reusable `ci` and `release` workflows of `we-the-rebel-alliance/.github` are pinned at commit
  `9845d9676dc7424f09171cec82ebefa97e77b88a`, which installs 2.4.5 in the smoke test and hands the runner's CA
  bundle to Node, so a job that fetches over TLS no longer fails with a chain error.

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
