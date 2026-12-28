# Capabilities

The plugin has two sources, nine actions, one bus event and 42 methods. Every method is reachable as an agent tool,
in Code Mode and over RPC under the id `colab`.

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

## The sources

- **`colab.runs`** is a personal, `work`-category events source over the plugin's own ledger: one event per finished
  consumer run or Enterprise job, with the backend, state, error code and accelerator as labels. It requires a signed-in
  account and reports that account's owner, matching `status` and `colab.runtimes`.
  The cursor is bound to the account, and the source nudges the bus after a write.
- **`colab.runtimes`** is a personal, `work`-category snapshot table of the account's Colab or Enterprise runtimes: spec,
  state, whether the plugin created it, taint, unverified price when the bundled table knows it, and idle shutdown. It declares the
  `bus` signal, backed by the `changed` emitter after runtime uploads, releases and plan commits.

## The methods

- **Reads.** `status` is the contract's short answer; `accounts_list` returns every configured alias with its server,
  backend, mode, non-secret connection details and `active` state without mutating active credentials; `usage` is the
  rich product status (`/colab` reads it); `probe` names the owner; `specs`, `runtimes`, `find`, `notebook`, `files`,
  `execution`, `jobs` and `schedules` read the provider; `events_list` and `runtimes_read` answer the sources.
- **Plans.** `plan_write` and `plan_delete` preview a runtime, job, schedule or Drive change, and the seven
  `plan_<tool>` methods preview `edit`, `run`, `cancel`, `upload`, `download`, `pause` and `cleanup`. Each answers
  `{ method, output, changes, trust }`; the register mints the `planId`. They write nothing. Spend previews also carry a
  structured `cost`: exact whole USD microdollar bounds and explicitly unverified list-price provenance for Enterprise
  jobs and schedules, or runtime-hour/time bounds with pricing `unknown` for consumer runtimes and runs. On stock
  OpenCode paid consumer `runtime.create` and `run` previews carry the contract's unknown-price bound (`runtime-hours`
  or `seconds`), never `usd_micros: 0`, and their commits ask freshly with `metadata: { required: true, input }` and no
  saved answer before dispatch. A hosted or signed-grant path stays strictly USD-bounded and refuses a paid consumer
  commit before dispatch because Google publishes no consumer compute rate or enforceable USD ceiling; the free tier
  has no charge and stays usable, and every configured option ceiling still refuses over-limit work.
- **Commits.** `write` and `delete`, and each tool that previews its own change, take only `{ planId }`, read the stored
  plan and re-check what the preview showed. `write` and `run` declare `effect: "ask"`, so every host asks before the
  paid or changing commit even at `access: "all"`. Enterprise commits revalidate the bound against the current
  `maxJobUsdCeiling` before dispatch and return the estimate as unsettled (`measured: false`, `settled: false`), with
  Google Cloud Billing named as the reconciliation authority; a missing answer leaves a durable reservation rather than
  an invitation to retry. On stock OpenCode every paid consumer commit runs after its fresh forced question and every
  option ceiling still refuses over-limit work; still not yet working on stock OpenCode elsewhere in the family:
  `model` admin, `catalog`, Decisions' collector and `artifacts` `ask_app_agent`.
- **Changes.** `edit` edits a local notebook atomically; `run` executes code or cells on a runtime the plugin created;
  `cancel` interrupts a run or cancels a job; `upload` and `download` move files; `pause` pauses an Enterprise schedule;
  `cleanup` releases the idle runtimes of the plugin's own.
- **Exports.** `download` leaves the provider and writes only inside the project or an allowed root.

## The actions

There are nine actions, each bound one-to-one with its commit method, so `register` maps every commit to the grant's
action without guessing. `colab.write` and `colab.delete` are previewed by `plan_write` and `plan_delete` and committed
by `write` and `delete`; each input is a discriminated one-of over its plan actions. `colab.edit`, `colab.run`,
`colab.cancel`, `colab.upload`, `colab.download`, `colab.pause` and `colab.cleanup` are the seven direct change tools,
each previewed by its own `plan_<tool>` and committed by the tool itself. Every input carries a title on every property,
so a host can render the preview, bind the person's consent to the exact input and commit the plan under a host-signed
action grant. `colab.write` and `colab.run` combine the `spend` effect because they create jobs, schedules, runtimes or
runtime compute; `write` and `run` also carry `effect: "ask"`. `colab.delete` and `colab.cleanup` are `irreversible`
because no tested undo action exists. `colab.edit`, `colab.cancel`, `colab.upload`, `colab.download` and `colab.pause`
declare the `local` effect: they reach no person, spend no money and are not irreversible. Every action has a title,
one-sentence description and `reversible: false`.

## The bus

`changed` is emitted after every successful non-read method and every commit, with the capability area, the account and
the action as the short reason; an app re-reads the area. The kit's `events.emitted` stays `["changed"]`.

- **`colab.runs`**: `run`, `cancel`, and the `job.*` commits.
- **`colab.runtimes`**: `upload`, `cleanup`, and the `runtime.*` commits.
- **Notebooks**: `edit` and the `drive.*` commits.
- **`colab.schedules`**: `pause` and the `schedule.*` commits.
- **`colab.files`**: `download` is an export that changes only files in the project, so it nudges the file area rather
  than a provider source.

`colab.runs` and `colab.runtimes` are sources; the other three are app areas with no source of their own. `plan_write` and
`plan_delete` write nothing, so they emit nothing.
