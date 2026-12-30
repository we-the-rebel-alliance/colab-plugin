# Runtimes and execution

A consumer account runs code on a Colab runtime the plugin created. The plugin never runs on a runtime it did not
create, and refuses one where it sees credentials or another client.

## Read the specs

`specs` lists the runtime specs the account may use, with the accelerator allow-list verdict. A spec names a variant, a
shape and an accelerator: `VARIANT_CPU`, `VARIANT_GPU` or `VARIANT_TPU`, `SHAPE_STANDARD` or `SHAPE_HIGHMEM`, and an
accelerator such as `NONE`, `T4` or `L4`. `accelerators` defaults to `["NONE", "T4", "L4"]`; a spec outside the list is
refused with `ACCELERATOR_NOT_ALLOWED`.

## Create a runtime

A runtime is a plan:

```text
plan_write({ "action": "runtime.create", "params": { "spec": { "variant": "VARIANT_CPU", "shape": "SHAPE_STANDARD", "accelerator": "NONE" }, "keep": ["/content/outputs/**"] } })
```

The preview names the spec, the tier, the paths that will be kept and a structured cost (and the lease when `automation`
is enabled; when `automation` is `off`, the default, nothing releases the runtime automatically and the preview says so).
Consumer compute has no published per-hour price or balance, so the cost block reports runtime-hours with the pricing
marked `unknown`, never as a zero-dollar figure. On stock OpenCode a paid (`PRO` or `PRO_PLUS`) plan carries the
contract's unknown-price bound `{ kind: "unknown", unit: "runtime-hours", note }` (with `limit: maxRuntimeHours` when
auto-release is enabled), never `usd_micros: 0`. Under `ask-changes` or a user ask rule its commit asks freshly with
`metadata: { required: true, input }` and no saved answer before creating the runtime; the default `all` runs changes
by default. A hosted or signed-grant path stays strictly USD-bounded and refuses a paid `runtime.create` before
dispatch with `ESTIMATE_UNKNOWN` and zero provider creates; the free tier has no charge and creates normally. `write`
commits the plan with its `planId`. The register keeps a plan for 15 minutes, and a plan commits once.

`maxRuntimes` (default 1) caps the runtimes of the plugin's own on one account at a time. A create over the cap is
refused with `RUNTIME_CAP`, and the message names a runtime to reuse or release. When auto-release is enabled,
`maxRuntimeHours` sets the lease and the unknown-price runtime-hours limit; a configured runtime-hours budget still refuses a create over it. A create
dispatched without a confirmed answer keeps a durable `creating` record marked uncertain; do not retry automatically,
read `runtimes` and release it by plan if it exists.

## Run code

`run` executes code or notebook cells on a runtime the plugin created:

```json
{ "runtime": "runtimes/abc", "notebook": { "path": "analysis/clean.ipynb" }, "cells": { "from": 0, "to": 3 } }
```

Pass exactly one of `code` and `notebook`; `cells` narrows a notebook run (`"all"`, a list of ids or indexes, or a
`from` and `to` pair). A run may wait for its answer (`wait`), write its outputs back into the notebook (`writeBack`),
and stop after `timeoutSec` or `maxRunSeconds` (default six hours). The preview and ask show the resolved timeout
bound, `maxRunSeconds` and a structured cost. A `timeoutSec` above `maxRunSeconds` is refused. On stock OpenCode a paid
consumer run carries the contract's unknown-price bound `{ kind: "unknown", unit: "seconds", limit: maxRunSeconds, note }`,
never `usd_micros: 0`. Under `ask-changes` or a user ask rule its commit asks freshly with `metadata: { required: true,
input }` and no saved answer before any Jupyter call; the result reports the unknown cost as unsettled and `charged:
true`. A hosted or signed-grant path
stays strictly USD-bounded and refuses a paid consumer run before any Jupyter call because its compute has no published
USD rate or enforceable USD ceiling. A free-tier runtime runs normally, reports cost class `free`, and returns measured
elapsed seconds/runtime-hours with `charged: false`. The first write to a kernel starts a session named by `session`, so
a later run reuses it. A post-dispatch stream failure, kernel death or lost create answer is reported as uncertain with
any durable reservation kept: read `execution` and the runtime files to reconcile and do not retry automatically.

A kernel that is busy refuses a second run with `KERNEL_BUSY`. `cancel` interrupts the run, or restarts the kernel with
`restart: true`, which loses its state. `execution` pages a cell's output in full.

Colab's own UI APIs (`drive.mount`, `auth`, `userdata`) are refused with `COLAB_UI_API`. Move files with `upload` and
`download`, and pass values in code.

## See the cost

`runtimes` lists each runtime's spec, state, whether the plugin created it, taint, idle time, lease and hourly price
where known. `status` and `/colab` show the account states, the runtimes, the runs in flight and the cost, with
unverified pricing provenance disclosed for Enterprise estimates.

## Release a runtime

`cleanup` releases the idle runtimes of the plugin's own, after `plan_cleanup` shows the exact runtimes and the host
confirms the commit. The background loop is off by default; setting `automation` to `auto` or `on` is an explicit
choice to release idle runtimes after `autoReleaseMinutes` idle (default 20), or `maxRuntimeHours` alive (default 4).
`/colab-cleanup` reports what costs money and releases nothing. Only the paths in `keep` survive; everything else on
the runtime is reported lost.

An Enterprise account runs whole notebooks as jobs instead. See [Colab Enterprise](enterprise.md).
