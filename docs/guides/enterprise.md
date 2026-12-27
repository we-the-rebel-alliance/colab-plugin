# Colab Enterprise

A Colab Enterprise account runs a whole notebook as a job on Vertex AI, and keeps that notebook on a schedule. Set the
alias's `backend` to `enterprise`, with its `project`, `region` and `outputBucket`:

```json
{
  "accounts": {
    "work": { "backend": "enterprise", "project": "my-project", "region": "us-central1", "outputBucket": "gs://my-notebooks/output" }
  }
}
```

An Enterprise job needs an identity: a `serviceAccount` (recommended) or `runAsUser: true` to run as the signed-in
person. Without either, the plan is refused with `RUN_IDENTITY_REQUIRED`.

## The reads

An interactive account's jobs, schedules, runtime templates and runtimes are read by Google Cloud's Agent Platform MCP
server, which the plugin registers once per alias. The manifest's `mcp:` methods pass the server's own tools through:

- `mcp:notebook_execution_list_jobs` and `mcp:notebook_execution_get_job`;
- `mcp:list_notebook_execution_schedules` and `mcp:get_notebook_execution_schedule`;
- `mcp:colab_enterprise_list_notebook_runtime_templates`, `mcp:colab_enterprise_list_notebook_runtimes` and
  `mcp:colab_enterprise_get_notebook_runtime`;
- `mcp:get_operation`.

The plugin's own copies of those reads refuse with `MCP_HANDOFF` and name the tool. The plugin keeps its plans, cost
view and sources because the server offers no preview, cost or cursor, and every create, update and delete stays the
plugin's plan and commit. A headless `adc` or `token` account has no MCP sign-in, so it keeps the plugin's own reads.

`jobs` lists the account's jobs with state, timings, compute, schedule and error. `schedules` lists each schedule's cron,
state, next runs, bounds and worst-case cost.

## Run a notebook now

```text
plan_write({ "action": "job.create", "params": { "notebook": { "path": "analysis/train.ipynb" }, "displayName": "train", "machine": "e2-standard-4", "timeoutMinutes": 60, "maxUsd": 5 } })
```

The notebook is a local path or a `gs://` URI. `template` names an existing runtime template instead of a machine. The
preview names the compute, the timeout, the unverified bundled price table and assumed region, exact whole-microdollar
estimate, bound, cap and ceiling, and marks the figure as an unverified list-price estimate (`measured: false`,
`settled: false`, `pricing.verified: false`); `write` commits it with its `planId` and asks first through
`effect: "ask"`.

The estimate is checked against `maxJobUsd` (default 5) and the hard ceiling `maxJobUsdCeiling` (default 50); a plan
over the cap is refused with `COST_CAP`. Caps, ceilings and positive rates must convert exactly to whole USD
microdollars. The commit revalidates the bound against the current ceiling and the account region before dispatch. The
estimate excludes provisioning time, a template's own disk and Google's actual billed amount; the bundled table has no
pricing source artifact or verified retrieval date in this repository. Google Cloud Billing is the reconciliation
authority, and the commit result keeps the estimate unsettled rather than claiming a measured charge. A lost answer
leaves a durable uncertain reservation that blocks a duplicate create. `enterpriseMachine` (default `e2-standard-4`) and
`jobTimeoutMinutes` (default 60) fill in what the plan leaves out.

`execution` reports a job's state and can fetch its output notebook; when a job finishes, the ledger keeps its
provider-reported elapsed seconds alongside the estimate. `cancel` cancels a job by id.

## Schedule a notebook

```text
plan_write({ "action": "schedule.create", "params": { "notebook": { "path": "analysis/report.ipynb" }, "displayName": "nightly report", "cron": "0 2 * * *", "timeZone": "Europe/Berlin", "maxRunCount": 30 } })
```

`cron` and `timeZone` set the cadence; `maxRunCount` and `endTime` bound it. `schedule.update` changes the cron, the time
zone or the bounds, schedule.resume starts a paused one again, and schedule.delete removes it. `pause` pauses a
schedule immediately and loses no run. Create, update and resume all check the account budget before preview and
commit, return the same structured unverified list-price cost with per-run/per-month bounds, and mark schedules'
future charges as unsettled estimates. A schedule create keeps a durable reservation before dispatch; a lost answer,
provider cancellation or failed reconciliation stays uncertain and does not invite an automatic retry.

`provisioningMarginMinutes` (default 10) is added to a job's timeout when the plugin checks a schedule's cron gap.

## Costs

The bundled price table gives each machine and accelerator an illustrative hourly estimate. Its provenance is
explicitly unverified because no pricing source artifact or retrieval record is present in this repository; every
estimate carries `pricing.status: "unverified"`, `pricing.verified: false` and the evidence gap. A region outside the
table's assumed region needs every component in `rates`; inside it, an override replaces the table's rate. A schedule's
`worstCaseUsdPerRun` and `worstCaseUsdPerMonth` use the timeout and the cron, so a person sees the estimate before
committing. The structured `cost` object keeps exact whole microdollars (`usdMicros`, `usdPerHourMicros`) separate from
rounded display dollars, labels `estimate` versus `measured`, and records `measured: false`, `settled: false`,
`chargeStatus: "unsettled"` and the unverified provenance. Actual Google billed currency is still unknown until
reconciled in Google Cloud Billing.
