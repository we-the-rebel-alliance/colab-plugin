# Troubleshooting

## Start here

`/colab` shows every alias with its backend, whether it is signed in, the runtimes, the runs in flight, the cost and the
last errors. `/colab-doctor` runs one small check per account and names the one next step. `status` is the same short
answer for an agent, and `usage` is the rich status `/colab` reads.

## `status` says `needs_sign_in`

Run `/connect` and choose the Colab server's integration for that alias. A headless account with `mode: "adc"` needs
Application Default Credentials; one with `mode: "token"` needs the variable named by `tokenEnv`.

## `HOST_UNTESTED`

The running OpenCode is outside `>=2.4.1 <2.5.0`. Install a tested release, or set `allowUntestedHost: true` for an
untested one.

## A write is refused with `PERMISSION_DENIED`

The plugin's `access` level is `read-only`, the account profile is `read`, or an RPC commit has no answered ask or
action grant. A `read` profile refuses every change on that account even when the sign-in holds a write scope.

## A plan is refused with `PLAN_INVALID` or `PLAN_USED`

A plan lasts 15 minutes and commits once. Plan again and pass the new `planId`. A plan whose target moved is refused
with `PLAN_CHANGED`: read the target again, then plan.

## `/colab` is empty or unavailable

Check that the plugin entry is in `opencode.json` and that `opencode plugin list` shows it. The rich status is also the
`usage` method.

## A runtime is refused

- `RUNTIME_NOT_OURS`: the plugin runs only on a runtime it created. Plan a `runtime.create`.
- `RUNTIME_HAS_CREDENTIALS` or `RUNTIME_SHARED`: the runtime is tainted for good. Plan a fresh one and release this
  one.
- `RUNTIME_CAP`: `maxRuntimes` runtimes of the plugin's own are running. Reuse the one the message names, or release
  one with `/colab-cleanup`.
- `RUNTIME_GONE`: the runtime ended. Plan a new `runtime.create` with the same spec.
- `CAPACITY_UNAVAILABLE` or `USAGE_LIMIT`: Google has no capacity now, or the account's compute is exhausted. Pick
  another eligible spec or try later.

## A run is refused

- `KERNEL_BUSY`: the kernel runs another run. Wait with `execution`, or use another `session`.
- `RUN_TIMEOUT`: `timeoutSec` was reached and the kernel was interrupted. Raise it up to `maxRunSeconds`, or use an
  Enterprise job.
- `COLAB_UI_API`: the code called `drive.mount`, `auth` or `userdata`. Move files with `upload` and `download`.
- `KERNEL_DIED`: often memory. Rerun, or pick a high-memory spec if the account is eligible.

## A notebook edit is refused

`NOTEBOOK_CHANGED` means the file differs from `ifHash`. Read it again with `notebook`, then edit. `PATH_REFUSED` means
the path is outside the project and the allowed roots, or a symbolic link escapes; use a path inside the project or set
`allowedRoots`.

## An Enterprise plan is refused

- `PROJECT_REQUIRED` or `BUCKET_REQUIRED`: set the alias's `project`, `region` and `outputBucket`.
- `RUN_IDENTITY_REQUIRED`: set `serviceAccount` (recommended) or `runAsUser: true`.
- `COST_CAP`: the estimate is over `maxJobUsd`. Pick a smaller machine or a shorter timeout, or raise `maxUsd` up to
  `maxJobUsdCeiling`.
- `API_DISABLED` or `PERMISSION_DENIED`: the message names the API to enable or the role to ask for.

## A sign-in form is refused

`AUTH_CLIENT_INVALID` means the form has only half the client, a value in the wrong format, or a JSON that is not
Google's downloaded client JSON. Enter both the client id and the secret of the same Desktop app client.
`AUTH_REDIRECT_INVALID` means `redirectUri` or `callbackPort` is not usable as given; set an absolute https URL and a
port, or leave both unset for a loopback redirect. `AUTH_REDIRECT_MISMATCH` means Google would refuse the redirect: use
a Web application client that lists it, or leave `redirectUri` unset for a Desktop app client.
`AUTH_WRITE_UNCONFIRMED` means Read and write was chosen without confirming the write scopes; sign in again and confirm
them, or choose Read-only.
