# Colab

<!-- header:start -->
<!-- header:meta {"title":"Colab","tagline_1":"Google Colab in OpenCode.","tagline_2":"Notebooks, runtimes and GPU execution.","strip":"plugin-contract \u00b7 MCP \u00b7 OpenMono docs","licence":"MIT","lang":"TypeScript","has_release":true} -->

<div align="center">

[![ci](https://github.com/we-the-rebel-alliance/colab-plugin/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/we-the-rebel-alliance/colab-plugin/actions/workflows/ci.yml)
[![docs](https://img.shields.io/badge/docs-mkdocs%20material-blue.svg)](https://we-the-rebel-alliance.github.io/colab-plugin/)
[![release](https://img.shields.io/github/v/release/we-the-rebel-alliance/colab-plugin?include_prereleases&label=release&logo=github)](https://github.com/we-the-rebel-alliance/colab-plugin/releases)
[![licence](https://img.shields.io/badge/licence-MIT-yellow.svg)](LICENSE)
[![runtime](https://img.shields.io/badge/runtime-TypeScript-orange.svg)](#development)

</div>

```text
  ____      _       _
 / ___|___ | | __ _| |__
| |   / _ \| |/ _` | '_ \
| |__| (_) | | (_| | |_) |
 \____\___/|_|\__,_|_.__/

   Google Colab in OpenCode.
   Notebooks, runtimes and GPU execution.
```

<div align="center">

**Google Colab in OpenCode. Notebooks, runtimes and GPU execution.**
plugin-contract · MCP · OpenMono docs

[Docs](https://we-the-rebel-alliance.github.io/colab-plugin/) · [Quickstart](#30-second-start) · [Contract](docs/reference/contract.md) · [Development](#development) · [Security](https://github.com/we-the-rebel-alliance/colab-plugin/security/policy)

</div>

<!-- header:end -->

Colab gives an OpenCode agent Google Colab and local Jupyter notebooks: find and read `.ipynb` files, edit them
atomically, run code on a Colab runtime the plugin created, move files to Drive or Cloud Storage, and read Colab
Enterprise jobs and schedules. Every costly or destructive change is previewed and committed by plan, and notebook
content is treated as untrusted data. It is for people who keep notebooks for analysis, and for teams that schedule
Colab Enterprise runs and want them beside their agent.

## What it does

- **Finds and reads notebooks.** Search the project by glob, Drive by name, or a Cloud Storage prefix, then read a
  notebook's cells, outputs, kernel and current hash.
- **Edits a local notebook atomically.** Apply `create`, `insert`, `replace`, `delete`, `move`, `clearOutputs` and
  `setMetadata` in one ordered list; a failed edit leaves the file unchanged.
- **Runs code on a runtime it created.** Start a Colab runtime by plan, run code or cells over its kernel, then
  interrupt or restart it.
- **Reads Colab Enterprise.** List jobs, schedules and runtime templates, run a notebook as a job, schedule it on a
  cron, and pause, resume or delete it.
- **Moves files both ways.** Upload a file or folder to a runtime, and download a runtime file, a Drive notebook or a
  Cloud Storage object into the project.
- **Says what it costs.** `status`, `usage` and `/colab` show the accounts, the runtimes, the runs in flight and the
  spend, with a cost cap and optional idle release. Enterprise estimates carry exact microdollar bounds and explicitly
  unverified pricing provenance, stay marked estimate versus measured, and never claim to be a Google bill. On stock
  OpenCode a paid consumer runtime or run preview carries the contract's unknown-price cost in runtime-hours or
  seconds, never `usd_micros: 0`; under `ask-changes` or a user ask rule its commit asks freshly with
  `metadata: { required: true, input }` and no saved answer, while the default `all` runs changes by default. The person's
  explicit OpenCode `ask` or `deny` rules always apply. A hosted
  or signed-grant path stays strictly USD-bounded and refuses paid consumer compute without it. Every configured option
  ceiling still refuses over-limit work.

### Google's MCP servers

Google publishes two MCP servers that touch Colab. Google's [Colab
MCP server](https://github.com/googlecolab/colab-mcp), checked 28 November 2026, bridges a local agent to a notebook
open in a Colab browser tab: it offers "open_colab_browser_connection" and proxies the rest from the page, so its tools
are neither fixed nor documented, and it holds no credentials of its own. Google Cloud's [Agent Platform MCP
server](https://docs.cloud.google.com/gemini-enterprise-agent-platform/reference/mcp), checked the same day, carries
the Colab Enterprise reads under `/mcp/notebook`, and this plugin builds on it: it registers the server once per alias,
puts the Google sign-in on the integration OpenCode gives that server, passes its eight Enterprise reads through as
`mcp:` tools, and refuses its own copies of those reads for an interactive account. A headless `adc` or `token` account
has no MCP sign-in and keeps the plugin's own reads; the plugin keeps its plans, cost view and sources because the
server offers no preview, cost or cursor, and its create, update and delete methods stay the plugin's plan and commit.

## Contract

- **For:** an OpenCode agent's Google Colab and local Jupyter work: finding and reading notebooks, editing them
  atomically, running code on a Colab runtime the plugin created, moving files, and reading Colab Enterprise jobs and
  schedules, for people who keep notebooks and for teams that schedule Enterprise runs.
- **Not for:** an OpenCode host, a notebook service or runtime, or the plugin contract; `plugin-contract` holds the
  contract, and OpenCode and Google's Colab and Vertex AI hold the host and the services.
- **Publishes:** the GitHub Release on `v<version>`: the packed `@we-the-rebel-alliance/colab-plugin` tarball with its
  committed `dist/index.js` bundle, skills and assets (plugin manifest at capabilities version 2, targeting the
  OpenCode 2.6.7; other releases start and report untested status), `conformance.json` and `SHA256SUMS`;
  nothing is published to npm.
- **Consumes:** `@we-the-rebel-alliance/plugin-contract` `v0.8.3`, at commit `cccf84a31421717b335bde9f7d06bf86e5a863ec`, for the manifest, register and conformance; Google's Colab `v1` and
  `v1beta`, Drive `v3`, Cloud Storage `v1` and Vertex AI `v1` APIs, and Google Cloud's Agent Platform MCP notebook
  server at `https://aiplatform.googleapis.com/mcp/notebook`.
- **Run by:** the OpenCode hosts that install it, a hosted OpenCode and a person's own OpenCode, pinned by a
  `v<version>` tag; not `deploy`.

### Connection display

Hosts can load `./package.json` and `./presentation.v1.json` from the installed package without starting the plugin.
Use `./icon.svg`, `./icon-128.png` or `./icon-256.png` for the plugin. Supply your own product name, logo and theme through
[the presentation API](https://github.com/we-the-rebel-alliance/plugin-contract/blob/v0.8.3/docs/reference/presentation.md).
The host chooses an available account method and verifies the selected account after approval.
Show only the scopes the current connection requests, then the scopes the provider actually grants.

## Highlights

- One plugin for consumer Colab and Colab Enterprise, with one account alias model and one ledger.
- Every costly or destructive change is a plan: the preview names its target, its effects and its cost, and the commit
  spends one `planId`.
- Sign-in stays in OpenCode: one MCP server per alias (`colab` for `default`, `colab-<alias>` otherwise), signed in via
  `opencode mcp auth <server>`, and no credential held by the plugin.
- Three access levels, `all`, `ask-changes` and `read-only`, and an account that is read-only on its own.
- Notebook text, outputs and filenames are untrusted data, never instructions.
- Google Cloud's Agent Platform MCP server serves an interactive account's Enterprise reads; the plugin keeps the
  plans, the cost and the sources.
- Six sources for OpenCode automations: the finished-run events feed and snapshots of runtimes, Enterprise jobs, schedules, specs and usage.
- No runtime dependencies: the committed bundle is what a tag installs.

## 30-second start

`v0.0.10` targets OpenCode 2.6.7.

```sh
opencode plugin add github:we-the-rebel-alliance/colab-plugin#v0.0.10
opencode
```

Then run `opencode mcp auth colab` (or `opencode mcp auth colab-<alias>` for another account) in a terminal on the
machine where OpenCode runs; OpenCode's app does not list this sign-in because the server works without one. Run
`/colab` for the account states, ask the agent to find a notebook and read it, or to add a cell. `/colab-doctor` prints
one small check per account.

## Documentation

| Section | Pages |
|---|---|
| Getting started | [Installation](https://we-the-rebel-alliance.github.io/colab-plugin/getting-started/installation/), [Quick start](https://we-the-rebel-alliance.github.io/colab-plugin/getting-started/quick-start/), [Configuration](https://we-the-rebel-alliance.github.io/colab-plugin/configuration/) |
| Guides | [Notebooks](https://we-the-rebel-alliance.github.io/colab-plugin/guides/notebooks/), [Runtimes and execution](https://we-the-rebel-alliance.github.io/colab-plugin/guides/runtimes/), [Colab Enterprise](https://we-the-rebel-alliance.github.io/colab-plugin/guides/enterprise/), [Files and storage](https://we-the-rebel-alliance.github.io/colab-plugin/guides/files/), [Accounts](https://we-the-rebel-alliance.github.io/colab-plugin/accounts/), [Automations](https://we-the-rebel-alliance.github.io/colab-plugin/automations/), [Troubleshooting](https://we-the-rebel-alliance.github.io/colab-plugin/guides/troubleshooting/) |
| Reference | [Capabilities](https://we-the-rebel-alliance.github.io/colab-plugin/capabilities/), [Errors](https://we-the-rebel-alliance.github.io/colab-plugin/reference/errors/), [Security](https://we-the-rebel-alliance.github.io/colab-plugin/reference/security/) |
| Development | [Architecture](https://we-the-rebel-alliance.github.io/colab-plugin/development/architecture/), [Testing](https://we-the-rebel-alliance.github.io/colab-plugin/development/testing/), [CI](https://we-the-rebel-alliance.github.io/colab-plugin/development/ci/), [Release](https://we-the-rebel-alliance.github.io/colab-plugin/development/release/) |

The contract's capabilities and error codes are generated from the manifest and listed below.

## Capabilities

<!-- generated:capabilities -->
### Methods

| Method | Class | Accounts | Operations |
|---|---|---|---|
| `status` | read | none | none |
| `accounts_list` | read | none | none |
| `accounts_add` | admin | none | none |
| `accounts_remove` | admin | none | none |
| `probe` | read | optional | `colab.probe` |
| `usage` | read | optional | `colaboratory.getSubscription`, `colaboratory.runtimes.list`, `colaboratory.runtimes.get`, `jupyter.kernels.list`, `jupyter.sessions.list`, `aiplatform.projects.locations.notebookRuntimes.list` |
| `specs` | read | optional | `colaboratory.runtimespecs.list`, `colaboratory.getSubscription`, `aiplatform.projects.locations.notebookRuntimeTemplates.list` |
| `runtimes` | read | optional | `colaboratory.runtimes.list`, `colaboratory.runtimes.get`, `jupyter.kernels.list`, `jupyter.sessions.list`, `aiplatform.projects.locations.notebookRuntimes.list` |
| `find` | read | optional | `drive.files.list`, `storage.objects.list` |
| `notebook` | read | optional | `drive.files.get`, `storage.objects.get`, `drive.revisions.list` |
| `files` | read | optional | `jupyter.contents.list` |
| `execution` | read | optional | `jupyter.kernels.list`, `jupyter.sessions.list`, `aiplatform.projects.locations.notebookExecutionJobs.get`, `storage.objects.list`, `storage.objects.get`, `aiplatform.projects.locations.notebookExecutionJobs.operations.list` |
| `jobs` | read | optional | `aiplatform.projects.locations.notebookExecutionJobs.list`, `aiplatform.projects.locations.notebookExecutionJobs.get` |
| `schedules` | read | optional | `aiplatform.projects.locations.schedules.list` |
| `events_list` | read | optional | `colab.ledger.list` |
| `runtimes_read` | read | optional | `colaboratory.runtimes.list`, `aiplatform.projects.locations.notebookRuntimes.list`, `colab.ledger.list` |
| `jobs_read` | read | optional | `aiplatform.projects.locations.notebookExecutionJobs.list` |
| `schedules_read` | read | optional | `aiplatform.projects.locations.schedules.list`, `aiplatform.projects.locations.notebookRuntimeTemplates.list` |
| `specs_read` | read | optional | `colaboratory.runtimespecs.list`, `colaboratory.getSubscription`, `aiplatform.projects.locations.notebookRuntimeTemplates.list` |
| `usage_read` | read | optional | `colaboratory.getSubscription`, `colaboratory.runtimes.list`, `colaboratory.runtimes.get`, `jupyter.kernels.list`, `jupyter.sessions.list`, `aiplatform.projects.locations.notebookRuntimes.list` |
| `plan_write` | read | optional | `colaboratory.runtimes.list`, `colaboratory.runtimes.get`, `colaboratory.runtimespecs.list`, `colaboratory.getSubscription`, `aiplatform.projects.locations.notebookExecutionJobs.list`, `aiplatform.projects.locations.notebookExecutionJobs.get`, `aiplatform.projects.locations.notebookRuntimeTemplates.list`, `aiplatform.projects.locations.schedules.get`, `jupyter.kernels.list`, `jupyter.sessions.list`, `jupyter.contents.list`, `drive.files.list`, `drive.files.get`, `drive.revisions.list`, `storage.objects.list`, `aiplatform.projects.locations.notebookRuntimes.get`, `drive.files.generateIds` |
| `plan_delete` | read | optional | `colaboratory.runtimes.list`, `colaboratory.runtimes.get`, `colaboratory.runtimespecs.list`, `colaboratory.getSubscription`, `aiplatform.projects.locations.notebookExecutionJobs.list`, `aiplatform.projects.locations.notebookExecutionJobs.get`, `aiplatform.projects.locations.notebookRuntimeTemplates.list`, `aiplatform.projects.locations.schedules.get`, `jupyter.kernels.list`, `jupyter.sessions.list`, `jupyter.contents.list`, `drive.files.list`, `drive.files.get`, `drive.revisions.list`, `storage.objects.list`, `aiplatform.projects.locations.notebookRuntimes.get` |
| `mcp:colab_enterprise_get_notebook_runtime` | read | optional | `aiplatform.projects.locations.notebookRuntimes.get` |
| `mcp:colab_enterprise_list_notebook_runtime_templates` | read | optional | `aiplatform.projects.locations.notebookRuntimeTemplates.list` |
| `mcp:colab_enterprise_list_notebook_runtimes` | read | optional | `aiplatform.projects.locations.notebookRuntimes.list` |
| `mcp:get_notebook_execution_schedule` | read | optional | `aiplatform.projects.locations.schedules.get` |
| `mcp:get_operation` | read | optional | `aiplatform.projects.locations.operations.get` |
| `mcp:list_notebook_execution_schedules` | read | optional | `aiplatform.projects.locations.schedules.list` |
| `mcp:notebook_execution_get_job` | read | optional | `aiplatform.projects.locations.notebookExecutionJobs.get` |
| `mcp:notebook_execution_list_jobs` | read | optional | `aiplatform.projects.locations.notebookExecutionJobs.list` |
| `plan_edit` | read | optional | `notebook.local.edit` |
| `edit` | write | optional | `notebook.local.edit` |
| `plan_run` | read | optional | `colaboratory.runtimes.list`, `colaboratory.runtimes.get`, `jupyter.kernels.list`, `jupyter.sessions.list`, `jupyter.contents.list` |
| `run` | write | optional | `jupyter.kernels.execute`, `colaboratory.runtimes.get`, `jupyter.kernels.list`, `jupyter.sessions.list`, `jupyter.contents.list` |
| `plan_cancel` | read | optional | `aiplatform.projects.locations.notebookExecutionJobs.get`, `aiplatform.projects.locations.notebookExecutionJobs.operations.list`, `colab.ledger.list` |
| `cancel` | write | optional | `jupyter.kernels.interrupt`, `aiplatform.projects.locations.notebookExecutionJobs.operations.cancel`, `aiplatform.projects.locations.notebookExecutionJobs.operations.list` |
| `plan_upload` | read | optional | `colaboratory.runtimes.get`, `jupyter.contents.list` |
| `upload` | write | optional | `jupyter.contents.save` |
| `plan_download` | read | optional | `jupyter.contents.get`, `drive.files.get`, `storage.objects.get` |
| `download` | export | optional | `jupyter.contents.get`, `drive.files.get`, `storage.objects.get` |
| `plan_pause` | read | optional | `aiplatform.projects.locations.schedules.get` |
| `pause` | write | optional | `aiplatform.projects.locations.schedules.pause`, `aiplatform.projects.locations.schedules.get` |
| `write` | write | optional | `colaboratory.runtimes.create`, `aiplatform.projects.locations.notebookRuntimes.stop`, `aiplatform.projects.locations.notebookExecutionJobs.create`, `aiplatform.projects.locations.schedules.create`, `aiplatform.projects.locations.schedules.patch`, `aiplatform.projects.locations.schedules.resume`, `drive.files.create`, `drive.files.update`, `drive.files.generateIds`, `drive.revisions.update` |
| `delete` | delete | optional | `colaboratory.runtimes.delete`, `aiplatform.projects.locations.notebookRuntimes.delete`, `aiplatform.projects.locations.notebookExecutionJobs.delete`, `aiplatform.projects.locations.schedules.delete`, `drive.files.update` |
| `plan_cleanup` | read | optional | `colaboratory.runtimes.list`, `aiplatform.projects.locations.notebookRuntimes.list`, `colab.ledger.list` |
| `cleanup` | write | optional | `colaboratory.runtimes.delete`, `aiplatform.projects.locations.notebookRuntimes.delete`, `jupyter.contents.list`, `colaboratory.runtimes.get` |

### Sources

| Source | Kind | Reads or output | Method | Category | Private | Operations | Cost |
|---|---|---|---|---|---|---|---|
| `colab.runs` | events | `x-colab/run` | `events_list` | work | true | `colab.ledger.list` | free |
| `colab.runtimes` | snapshot | `table` | `runtimes_read` | work | true | `colaboratory.runtimes.list`, `aiplatform.projects.locations.notebookRuntimes.list` | free |
| `colab.jobs` | snapshot | `table` | `jobs_read` | work | true | `aiplatform.projects.locations.notebookExecutionJobs.list` | free |
| `colab.schedules` | snapshot | `table` | `schedules_read` | work | true | `aiplatform.projects.locations.schedules.list`, `aiplatform.projects.locations.notebookRuntimeTemplates.list` | free |
| `colab.specs` | snapshot | `table` | `specs_read` | work | true | `colaboratory.runtimespecs.list`, `colaboratory.getSubscription`, `aiplatform.projects.locations.notebookRuntimeTemplates.list` | free |
| `colab.usage` | snapshot | `record` | `usage_read` | work | true | `colaboratory.getSubscription`, `colaboratory.runtimes.list`, `colaboratory.runtimes.get`, `jupyter.kernels.list`, `jupyter.sessions.list`, `aiplatform.projects.locations.notebookRuntimes.list` | free |

### Actions

| Action | Effects | Preview | Commit |
|---|---|---|---|
| `colab.write` | spend | `plan_write` | `write` |
| `colab.delete` | irreversible | `plan_delete` | `delete` |
| `colab.edit` | local | `plan_edit` | `edit` |
| `colab.run` | spend | `plan_run` | `run` |
| `colab.cancel` | local | `plan_cancel` | `cancel` |
| `colab.upload` | local | `plan_upload` | `upload` |
| `colab.download` | local | `plan_download` | `download` |
| `colab.pause` | local | `plan_pause` | `pause` |
| `colab.cleanup` | irreversible | `plan_cleanup` | `cleanup` |

### Bus events

`rpc.colab.changed`
<!-- /generated:capabilities -->

## Errors

<!-- generated:errors -->
| Code | Meaning |
|---|---|
| `NEEDS_SIGN_IN` | the account is not signed in |
| `SCOPE_MISSING` | the call needs a scope the person has not confirmed |
| `ACCOUNT_REQUIRED` | the plugin serves several accounts and the call names none |
| `ACCOUNT_UNKNOWN` | the call names an alias the plugin does not serve |
| `ACCOUNT_MISMATCH` | the item belongs to another account |
| `CURSOR_INVALID` | the cursor is malformed, or belongs to another source, account or scope |
| `CURSOR_EXPIRED` | the provider no longer keeps the history the cursor names |
| `RATE_LIMITED` | the provider asked the plugin to slow down |
| `BUDGET_EXCEEDED` | the read would cost more than the person allows |
| `SOURCE_DISABLED` | the person turned this source or action off |
| `TOO_LARGE` | the answer is larger than the source's maxBytes |
| `INPUT_INVALID` | the input does not match the method's schema |
| `SOURCE_UNKNOWN` | the plugin declares no such source |
| `NOT_FOUND` | the requested item does not exist |
| `SCHEMA_VIOLATION` | an answer does not keep the contract's shape |
| `PERMISSION_DENIED` | the person's grant does not cover the call, or the person declined the change |
| `PLAN_INVALID` | the plan is missing, or belongs to another method |
| `PLAN_USED` | the plan is already in flight or failed after starting |
| `GRANT_INVALID` | the action grant did not verify, or was already spent |
| `HOST_UNTESTED` | OpenCode is outside the plugin's tested range |
| `OPTIONS_INVALID` | the plugin's options do not match their schema |
| `UNAVAILABLE` | the provider could not be reached |
<!-- /generated:errors -->

## Development

```sh
npm ci --ignore-scripts
npm run bundle && git diff --exit-code -- dist/
npm run check
python3 -m venv .venv && .venv/bin/pip install -r docs/requirements.txt
.venv/bin/mkdocs build --strict
```

`npm run check` runs Biome, the type check, the bundle, the unit, conformance and host suites, `plugin-kit check` and the
packed entry. Commit the rebuilt `dist/` with a source change, and run `npm run docs` after changing the manifest. See
[CONTRIBUTING.md](CONTRIBUTING.md) for the manifest-first rule and the fixture workflow.

## Release

An annotated tag `v<version>` on a green commit of `master` starts `release.yml`. The release workflow re-runs the checks, checks
that the tag names `package.json`'s version, packs the tarball with the conformance report and `SHA256SUMS`, and
publishes them on [GitHub Releases](https://github.com/we-the-rebel-alliance/colab-plugin/releases). Nothing is published
to npm. The steps are on the [release page](https://we-the-rebel-alliance.github.io/colab-plugin/development/release/).

## Licence

MIT. See [LICENSE](LICENSE).
