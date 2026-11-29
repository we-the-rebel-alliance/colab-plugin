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

The preview names the spec, the hourly price and the paths that will be kept. `write` commits the plan with its
`planId`. The register keeps a plan for 15 minutes, and a plan commits once.

`maxRuntimes` (default 1) caps the runtimes of the plugin's own on one account at a time. A create over the cap is
refused with `RUNTIME_CAP`, and the message names a runtime to reuse or release.

## Run code

`run` executes code or notebook cells on a runtime the plugin created:

```json
{ "runtime": "runtimes/abc", "notebook": { "path": "analysis/clean.ipynb" }, "cells": { "from": 0, "to": 3 } }
```

Pass exactly one of `code` and `notebook`; `cells` narrows a notebook run (`"all"`, a list of ids or indexes, or a
`from` and `to` pair). A run may wait for its answer (`wait`), write its outputs back into the notebook (`writeBack`),
and stop after `timeoutSec` or `maxRunSeconds` (default six hours). The first write to a kernel starts a session named
by `session`, so a later run reuses it.

A kernel that is busy refuses a second run with `KERNEL_BUSY`. `cancel` interrupts the run, or restarts the kernel with
`restart: true`, which loses its state. `execution` pages a cell's output in full.

Colab's own UI APIs (`drive.mount`, `auth`, `userdata`) are refused with `COLAB_UI_API`. Move files with `upload` and
`download`, and pass values in code.

## See the cost

`runtimes` lists each runtime's spec, state, whether the plugin created it, taint, idle time, lease and hourly price.
`status` and `/colab` show the account states, the runtimes, the runs in flight and the cost.

## Release a runtime

`cleanup` releases the idle runtimes of the plugin's own. The background loop does the same when `automation` is `auto`
or `on`: after `autoReleaseMinutes` idle (default 20), or `maxRuntimeHours` alive (default 4). Only the paths in `keep`
survive; everything else on the runtime is reported lost.

An Enterprise account runs whole notebooks as jobs instead. See [Colab Enterprise](enterprise.md).
