# Errors

Every failure reads `CODE: What happened. Next step: What to do.` The message never carries notebook text, output text,
a token, a runtime URL or Google's own words; a detail the plugin cannot show is replaced with a safe sentence.

A tool result carries a `state` and, on a failure, a `refusal` with the code and the message. `refused` means nothing
ran; `failed` means the call ran and did not finish.

## The contract's codes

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
| `SCHEMA_VIOLATION` | an answer does not keep the contract's shape |
| `PERMISSION_DENIED` | the person's grant does not cover the call, or the person declined the change |
| `PLAN_INVALID` | the plan is missing, or belongs to another method |
| `PLAN_USED` | the plan is already in flight or failed after starting |
| `GRANT_INVALID` | the action grant did not verify, or was already spent |
| `HOST_UNTESTED` | OpenCode is outside the tested range; an untested release starts and reports untested status |
| `OPTIONS_INVALID` | the plugin's options do not match their schema |
| `UNAVAILABLE` | the provider could not be reached |

A plugin code reaches the contract's set through a fixed mapping: `AUTH_REQUIRED` becomes `NEEDS_SIGN_IN`,
`AUTH_SCOPE_MISSING` becomes `SCOPE_MISSING`, `BUDGET_REACHED` becomes `BUDGET_EXCEEDED`, `FILE_TOO_LARGE` becomes
`TOO_LARGE`, and a `NOT_FOUND` or a busy runtime becomes `INPUT_INVALID`. The message keeps the plugin's own detail.

## The plugin's own codes

The meanings below are the ones the message starts from; a raise site may give a more specific next step.

### Host, options and answers

| Code | Meaning |
|---|---|
| `HOST_UNTESTED` | OpenCode is outside the tested range; an untested release starts and `status` reports it as untested. Only a missing host function refuses. `allowUntestedHost` is accepted and has no effect. |
| `OPTIONS_INVALID` | A plugin option is unknown or has an invalid value. |
| `CANCELLED` | The call was stopped before it finished; a post-dispatch cancellation is treated as uncertain with no automatic retry. |
| `INPUT_INVALID` | The input does not fit the tool's schema. Nothing ran. |
| `ACCOUNT_UNKNOWN` | The account alias is not configured. |
| `ACCOUNT_REQUIRED` | More than one account is configured, none is named default, and the call named none. |
| `LEDGER_UNAVAILABLE` | The plugin's run ledger could not be read or written, or its lock was not released in time. |
| `RATE_LIMITED` | Google's quota refused the call after retries; `retryAfterSec` says when to retry. The Colab API quota is per client project, shared by every user of that client. |
| `UNAVAILABLE` | Google answered 5xx, or the network failed, after retries. |

### Accounts and sign-in

| Code | Meaning |
|---|---|
| `AUTH_REQUIRED` | No usable credential; reason session-control when a Workspace reauthentication policy expired a cloud-platform grant. |
| `AUTH_SCOPE_MISSING` | The sign-in lacks the scope this call needs; Google was not called. |
| `AUTH_CLIENT_REQUIRED` | No OAuth client is configured. |
| `MCP_HANDOFF` | The Enterprise read is served by Google's Agent Platform MCP server, so the plugin's own copy does not run it. |
| `AUTH_CLIENT_INVALID` | The sign-in form has only one of the client ID and secret, a value in the wrong format, a client JSON that is not Google's downloaded client JSON, or an answer that is not text. |
| `AUTH_REDIRECT_INVALID` | The sign-in's `redirectUri` is not an absolute https (or loopback http) URL, `callbackPort` is missing or not a port, or the loopback listener could not bind. |
| `AUTH_REDIRECT_MISMATCH` | Google would refuse the redirect for this client: a Desktop app client accepts only a loopback redirect, and a Web application client accepts only a redirect URI registered on it, exactly. Nothing was opened in the browser. |
| `AUTH_WRITE_UNCONFIRMED` | Read and write access was chosen in the sign-in form without confirming the write scopes. |
| `ADC_UNAVAILABLE` | Application Default Credentials found nothing. |
| `ADC_REFUSED` | ADC in a managed host that does not set `allowAdcInHost`. |
| `COLAB_API_UNAVAILABLE` | Google refused the Colab API for this client or project. |
| `API_DISABLED` | The Vertex AI, Compute, Dataform or Drive API is off in the project. |
| `PERMISSION_DENIED` | IAM refused the call; the message names the permission Google named. |
| `PROJECT_REQUIRED` | The Enterprise account lacks `project` or `region`. |
| `BUCKET_REQUIRED` | The Enterprise account lacks `outputBucket`. |
| `RUN_IDENTITY_REQUIRED` | An Enterprise job with no `serviceAccount` and no `runAsUser`. |

### Runtimes

| Code | Meaning |
|---|---|
| `RUNTIME_NOT_OURS` | The runtime was not created by this plugin. |
| `RUNTIME_HAS_CREDENTIALS` | A Drive mount or a Google credential is on the runtime; it is now tainted for good. |
| `RUNTIME_SHARED` | Another client's session or connection is on the runtime; it is now tainted for good. |
| `RUNTIME_UNVERIFIED` | The runtime check could not complete, its output did not parse, the probe kernel was restarted or replaced, or the runtime URL is not an allowed Google host. |
| `SPEC_NOT_ELIGIBLE` | The person's tier cannot use that runtime spec. |
| `ACCELERATOR_NOT_ALLOWED` | The accelerator is not in the `accelerators` option. |
| `RUNTIME_CAP` | `maxRuntimes` runtimes of the plugin's own are running. |
| `CAPACITY_UNAVAILABLE` | Google has no capacity for that spec now. |
| `USAGE_LIMIT` | Compute units or free usage are exhausted. |
| `TOO_MANY_RUNTIMES` | Colab's own runtime limit is reached. |
| `RUNTIME_GONE` | The runtime ended. |
| `RUNTIME_BUSY` | The runtime is busy: a run of the plugin's own is active on it, or another OpenCode process is using it. |
| `INTERACTIVE_UNSUPPORTED` | `run` on an Enterprise account: Enterprise runs whole notebooks as jobs. |

### Runs and jobs

| Code | Meaning |
|---|---|
| `KERNEL_BUSY` | The kernel session runs another run. |
| `KERNEL_DIED` | The kernel died after dispatch, often from memory; treat the outcome and usage as uncertain and do not retry automatically. |
| `RUN_TIMEOUT` | `timeoutSec` was reached and the kernel was interrupted. |
| `COLAB_UI_API` | The code called `drive.mount`, `auth`, `userdata` or another Colab UI API; the plugin declined it. |
| `JOB_FAILED` | The job failed. |
| `JOB_TIMEOUT` | The job hit its execution timeout. |
| `JOB_UNCANCELLABLE` | Cancel did not stop the job. |
| `RESULTS_UNAVAILABLE` | The output notebook is not in the bucket. |
| `UNCERTAIN` | A dispatch's outcome is unresolved (lost answer or post-dispatch failure); keep the reservation and reconcile without an automatic retry. |

### Notebooks and files

| Code | Meaning |
|---|---|
| `NOT_FOUND` | The notebook, cell, runtime, job, schedule or file was not found. |
| `NOTEBOOK_INVALID` | The file is not an nbformat 4 notebook. |
| `NOTEBOOK_CHANGED` | The file differs from `ifHash`, or changed during a run (the outputs are kept under `.colab/runs`). |
| `LOCAL_CHANGED` | A pull would overwrite local edits that were not pushed. |
| `PATH_REFUSED` | The path is outside the project and the allowed roots, or is a symlink. |
| `FILE_EXISTS` | The destination already exists. |
| `FILE_TOO_LARGE` | The file is over the size cap. |
| `UPLOAD_SECRET_REFUSED` | The file is secret-shaped (an env file, a key, a credential). |
| `DRIVE_CONFLICT` | Drive's head revision differs from the sync record's base. |

### Cost, plans and schedules

| Code | Meaning |
|---|---|
| `COST_CAP` | The Enterprise compute estimate is over the cap, or the previewed cap is over the current hard ceiling. |
| `ESTIMATE_UNKNOWN` | The machine, accelerator or region is not in the bundled unverified price table, a positive rate does not convert exactly to whole USD microdollars, or a hosted or signed-grant path has a paid consumer runtime or run with no published compute rate and enforceable USD ceiling. |
| `SCHEDULE_UNBOUNDED` | The schedule has no `maxRunCount` and no `endTime`. |
| `SCHEDULE_OVERLAP` | The shortest gap between occurrences is under the execution timeout plus the provisioning margin. |
| `BUDGET_REACHED` | The opt-in budget is reached; it counts list-price estimates, not authoritative Google bills. |
| `SHARE_UNSUPPORTED` | Sharing a Drive file or notebook is not part of this plugin. |
| `ACTION_UNSUPPORTED` | IAM, templates, setDefault and Enterprise runtime creation are not part of this build. |
| `PLAN_CHANGED` | What the plan previewed changed: eligibility, runtime state, the notebook hash, the Drive revision, or a cost estimate more than 10% higher. |
