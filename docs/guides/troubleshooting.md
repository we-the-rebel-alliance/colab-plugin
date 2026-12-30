# Troubleshooting

## Start here

`/colab` shows every alias with its backend, whether it is signed in, the runtimes, the runs in flight, the cost and the
last errors. `/colab-doctor` runs one small check per account and names the one next step. `status` is the same short
answer for an agent, and `usage` is the rich status `/colab` reads.

## `status` says `needs_sign_in`

Run `opencode mcp auth <server>` (`colab` for `default`, `colab-<alias>` for another alias) in a terminal on the machine
where OpenCode runs. OpenCode's app does not list this sign-in because the server works without one. A headless account
with `mode: "adc"` needs Application Default Credentials; one with `mode: "token"` needs the variable named by
`tokenEnv`.

## `HOST_UNTESTED`

The running OpenCode is outside the tested range. An untested release still starts and reports untested status; only a
missing required host API is refused, and `allowUntestedHost` cannot override that check. The plugin targets 2.6.7.

## A write is refused with `PERMISSION_DENIED`

The plugin's `access` level is `read-only`, the account profile is `read`, or an explicit user `deny` rule, a
declined prompt or a missing action grant refused the call. A `read` profile refuses every change on that account
even when the sign-in holds a write scope.

## A plan is refused with `PLAN_INVALID` or `PLAN_USED`

A plan lasts 15 minutes and commits once. Plan again and pass the new `planId`. A plan whose target moved is refused
with `PLAN_CHANGED`: read the target again, then plan.

## `/colab` is empty or unavailable

Check that the plugin entry is in `opencode.json` and that `opencode plugin list` shows it. The rich status is also the
`usage` method.

## A runtime is refused

- `ESTIMATE_UNKNOWN` on a paid consumer `runtime.create` or `run` over a hosted or signed-grant path: Google publishes
  no consumer compute rate or enforceable USD ceiling, so that path refuses before dispatch. On stock OpenCode the
  preview shows the unknown-price bound (`runtime-hours` or `seconds`); under `ask-changes` or a user ask rule the
  commit asks freshly before dispatch; use a Colab Enterprise account with its bundled unverified price table or a free-tier account when an exact USD bound is
  required, and do not retry a refused hosted path. Configured ceilings such as `maxRuntimes`, `maxRuntimeHours`,
  `maxRunSeconds` and runtime-hours budgets still refuse over-limit work.
- `RUNTIME_NOT_OURS`: the plugin runs only on a runtime it created. Plan a `runtime.create`.
- `RUNTIME_HAS_CREDENTIALS` or `RUNTIME_SHARED`: the runtime is tainted for good. Plan a fresh one and release this
  one.
- `RUNTIME_CAP`: `maxRuntimes` runtimes of the plugin's own are running. Reuse the one the message names, or release
  one with `plan_cleanup` and `cleanup` (or run `/colab-cleanup` for the report it would preview).
- `RUNTIME_GONE`: the runtime ended. Plan a new `runtime.create` with the same spec.
- `CAPACITY_UNAVAILABLE` or `USAGE_LIMIT`: Google has no capacity now, or the account's compute is exhausted. Pick
  another eligible spec or try later.

## A run is refused

- `KERNEL_BUSY`: the kernel runs another run. Wait with `execution`, or use another `session`.
- `RUN_TIMEOUT`: `timeoutSec` was reached and the kernel was interrupted. Raise it up to `maxRunSeconds`, or use an
  Enterprise job. A requested `timeoutSec` above `maxRunSeconds` is refused as `INPUT_INVALID` before dispatch.
- `COLAB_UI_API`: the code called `drive.mount`, `auth` or `userdata`. Move files with `upload` and `download`.
- `KERNEL_DIED`: often memory, and the outcome after dispatch is uncertain. Read `execution` and the runtime files to
  reconcile; do not retry automatically. Pick a high-memory spec only for a separately reviewed new run.

## A notebook edit is refused

`NOTEBOOK_CHANGED` means the file differs from `ifHash`. Read it again with `notebook`, then edit. `PATH_REFUSED` means
the path is outside the project and the allowed roots, or a symbolic link escapes; use a path inside the project or set
`allowedRoots`.

## An Enterprise plan is refused

- `PROJECT_REQUIRED` or `BUCKET_REQUIRED`: set the alias's `project`, `region` and `outputBucket`.
- `RUN_IDENTITY_REQUIRED`: set `serviceAccount` (recommended) or `runAsUser: true`.
- `COST_CAP`: the estimate is over `maxJobUsd`, or the cap set at preview is over the current `maxJobUsdCeiling`.
  Pick a smaller machine or a shorter timeout, or raise `maxUsd` within the ceiling; the commit rechecks the ceiling
  before dispatch.
- `ESTIMATE_UNKNOWN` on an Enterprise plan: the machine, accelerator or region is not in the bundled unverified table
  or `rates`, or a rate cannot convert exactly to whole USD microdollars. Pick a priced machine or add exact rates.
- `COST_CAP` or `BUDGET_REACHED` does not mean actual Google billing matches the estimate: the table gives an unverified
  list-price estimate (excluding provisioning time, a template's disk and actual billed usage). Reconcile in Google
  Cloud Billing.
- `UNCERTAIN` or post-dispatch `KERNEL_DIED`, `CANCELLED` or `UNAVAILABLE`: keep the durable reservation, reconcile
  with status or `execution`, and do not retry automatically.
- `API_DISABLED` or `PERMISSION_DENIED`: the message names the API to enable or the role to ask for.

## A sign-in form is refused

`AUTH_CLIENT_INVALID` means the form has only half the client, a value in the wrong format, or a JSON that is not
Google's downloaded client JSON. Enter both the client id and the secret of the same Desktop app client.
`AUTH_REDIRECT_INVALID` means `redirectUri` or `callbackPort` is not usable as given; set an absolute https URL and a
port, or leave both unset for a loopback redirect. `AUTH_REDIRECT_MISMATCH` means Google would refuse the redirect: use
a Web application client that lists it, or leave `redirectUri` unset for a Desktop app client.
`AUTH_WRITE_UNCONFIRMED` means Read and write was chosen without confirming the write scopes; sign in again and confirm
them, or choose Read-only.
