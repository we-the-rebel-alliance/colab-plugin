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
preview names the compute, the timeout and the estimated cost; `write` commits it with its `planId`.

The estimate is checked against `maxJobUsd` (default 5) and the hard ceiling `maxJobUsdCeiling` (default 50); a plan
over the cap is refused with `COST_CAP`. `enterpriseMachine` (default `e2-standard-4`) and `jobTimeoutMinutes` (default
60) fill in what the plan leaves out.

`execution` reports a job's state and can fetch its output notebook. `cancel` cancels a job by id.

## Schedule a notebook

```text
plan_write({ "action": "schedule.create", "params": { "notebook": { "path": "analysis/report.ipynb" }, "displayName": "nightly report", "cron": "0 2 * * *", "timeZone": "Europe/Berlin", "maxRunCount": 30 } })
```

`cron` and `timeZone` set the cadence; `maxRunCount` and `endTime` bound it. `schedule.update` changes the cron, the time
zone or the bounds, `schedule.resume` starts a paused one again, and `schedule.delete` removes it. `pause` pauses a
schedule immediately and loses no run.

`provisioningMarginMinutes` (default 10) is added to a job's timeout when the plugin checks a schedule's cron gap.

## Costs

The price table gives each machine and accelerator an hourly rate. A region outside the table needs every component
in `rates`; inside it, an override replaces the table's rate. A schedule's `worstCaseUsdPerRun` and
`worstCaseUsdPerMonth` use the timeout and the cron, so a person sees the ceiling before committing.
