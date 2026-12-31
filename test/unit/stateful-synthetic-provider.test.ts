/**
 * Stateful synthetic provider across restart: the provider state, credentials, counted effects, run ledger and plan
 * journal are durable files, and every call goes through the real handler table and contract register. It proves
 * permitted create, run, cancel and upload effects happen once, approved plans replay after restart with no extra
 * effect, a denied job or upload has no effect, and an event cursor resumes across a page boundary and restart.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, test } from "vitest"
import { register } from "@we-the-rebel-alliance/plugin-contract/register"
import { liveRun, resetLiveRuns } from "../../src/provider/execution/runs.js"
import { manifest } from "../../src/manifest.js"
import { handlersFor, openRestartWorld, type RestartWorld } from "../support/restart-provider.js"
import { DeclaredFailure, grantHarness } from "../support/register-harness.js"

const CONSUMER = "consumer:colab"
const CPU = { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" } as const
const directories: string[] = []

afterEach(() => {
  resetLiveRuns()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function temporary(): string {
  const directory = mkdtempSync(join(tmpdir(), "colab-stateful-"))
  directories.push(directory)
  return directory
}

async function registered(
  world: RestartWorld,
  options: Readonly<Record<string, unknown>>,
  input: { readonly access: "all" | "ask-changes"; readonly onAsk?: (request: { readonly action: string }) => void | Promise<void> },
) {
  const handlers = handlersFor(world)
  const harness = grantHarness({
    access: input.access,
    accounts: options["accounts"] as Readonly<Record<string, unknown>>,
    ...(input.onAsk === undefined ? {} : { decide: input.onAsk }),
  })
  const registration = await register(harness.ctx, manifest, handlers, { execution: { path: world.executionPath } })
  const call = (method: string, body: Readonly<Record<string, unknown>>) =>
    harness.call(method, { sessionID: "s1", input: body, consumer: CONSUMER })
  return { harness, registration, call }
}

describe("stateful synthetic provider across restart", () => {
  test("approves permitted create, run, cancel and upload once; replay after restart changes no provider state", async () => {
    const root = temporary()
    const options = { access: "ask-changes", accounts: { work: { access: "write" }, personal: { access: "write" } } }
    const first = openRestartWorld({ root, options })
    const asks: string[] = []
    const firstRun = await registered(first, options, {
      access: "ask-changes",
      onAsk: (request) => {
        asks.push(request.action)
      },
    })
    const plannedCreate = (await firstRun.call("plan_write", {
      account: "work",
      action: "runtime.create",
      params: { spec: CPU },
    })) as { planId: string; method: string }
    expect(plannedCreate.method).toBe("write")
    expect(first.provider.effects("runtime.create")).toHaveLength(0)
    const created = (await firstRun.call("write", { planId: plannedCreate.planId })) as {
      state: string
      output: { runtime: string; state: string }
    }
    expect(created.state).toBe("ok")
    expect(created.output.state).toBe("ready")
    const runtimeId = created.output.runtime
    expect(first.provider.effects("runtime.create")).toMatchObject([{ operation: "runtime.create", account: "work", target: runtimeId }])

    const plannedRun = (await firstRun.call("plan_run", {
      account: "work",
      runtime: runtimeId,
      code: "print(1)",
      wait: 10,
    })) as { planId: string; method: string }
    expect(plannedRun.method).toBe("run")
    const ran = (await firstRun.call("run", { planId: plannedRun.planId })) as { state: string; output: { state: string; cells: unknown[] } }
    expect(ran.state).toBe("ok")
    expect(ran.output).toMatchObject({ state: "ok", cells: [{ state: "ok" }] })
    expect(first.provider.effects("jupyter.kernels.execute")).toHaveLength(1)

    const plannedLongRun = (await firstRun.call("plan_run", {
      account: "work",
      runtime: runtimeId,
      code: "while True: pass",
      wait: 0,
    })) as { planId: string }
    const longRun = (await firstRun.call("run", { planId: plannedLongRun.planId })) as { state: string; output: { state: string; runId: string } }
    expect(longRun).toMatchObject({ state: "running", output: { state: "running", runId: expect.any(String) } })
    await expect.poll(() => first.provider.effects("jupyter.kernels.execute").length).toBe(2)
    const longRunId = longRun.output.runId
    const plannedCancel = (await firstRun.call("plan_cancel", { account: "work", runId: longRunId })) as { planId: string; method: string }
    expect(plannedCancel.method).toBe("cancel")
    const cancelled = (await firstRun.call("cancel", { planId: plannedCancel.planId })) as {
      state: string
      output: { state: string; action: string }
    }
    expect(cancelled).toMatchObject({ state: "ok", output: { state: "ok", action: "interrupted" } })
    await liveRun(longRunId)?.done
    expect(first.provider.effects("jupyter.kernels.interrupt")).toHaveLength(1)

    writeFileSync(join(root, "project", "upload.txt"), "synthetic upload\n")
    const plannedUpload = (await firstRun.call("plan_upload", {
      account: "work",
      runtime: runtimeId,
      path: "upload.txt",
    })) as { planId: string; method: string }
    expect(plannedUpload.method).toBe("upload")
    const uploaded = (await firstRun.call("upload", { planId: plannedUpload.planId })) as {
      state: string
      output: { state: string; runtime: string; bytes: number }
    }
    expect(uploaded).toMatchObject({ state: "ok", output: { state: "ok", runtime: runtimeId, bytes: 17 } })
    expect(first.provider.effects("jupyter.contents.save")).toHaveLength(1)
    expect(first.provider.content(runtimeId, "/content/upload.txt")).toBe("synthetic upload\n")
    expect(asks).toEqual(expect.arrayContaining(["colab.write", "colab.run", "colab.cancel", "colab.upload"]))

    const accepted = [
      { method: "write", planId: plannedCreate.planId, answer: created },
      { method: "run", planId: plannedRun.planId, answer: ran },
      { method: "run", planId: plannedLongRun.planId, answer: longRun },
      { method: "cancel", planId: plannedCancel.planId, answer: cancelled },
      { method: "upload", planId: plannedUpload.planId, answer: uploaded },
    ]
    const beforeRestart = first.provider.snapshot()
    expect(beforeRestart.effects.map((effect) => effect.operation)).toEqual([
      "runtime.create",
      "jupyter.kernels.execute",
      "jupyter.kernels.execute",
      "jupyter.kernels.interrupt",
      "jupyter.contents.save",
    ])
    await firstRun.registration.dispose()
    resetLiveRuns()

    const second = openRestartWorld({ root, options })
    expect(second.provider.content(runtimeId, "/content/upload.txt")).toBe("synthetic upload\n")
    const replayAsks: string[] = []
    const secondRun = await registered(second, options, {
      access: "ask-changes",
      onAsk: (request) => {
        replayAsks.push(request.action)
      },
    })
    const effectsBeforeReplay = second.provider.effects()
    for (const entry of accepted) {
      const replayed = await secondRun.call(entry.method, { planId: entry.planId })
      expect(replayed, entry.method).toEqual(entry.answer)
    }
    expect(second.provider.effects()).toEqual(effectsBeforeReplay)
    expect(second.provider.effects()).toHaveLength(5)
    expect(second.provider.snapshot().effects).toEqual(beforeRestart.effects)
    expect(replayAsks).toEqual(expect.arrayContaining(["colab.write", "colab.run", "colab.cancel", "colab.upload"]))

    // A deliberate new request after restart is distinguishable from replay and makes exactly one new effect.
    writeFileSync(join(root, "project", "upload.txt"), "second upload\n")
    const freshPlan = (await secondRun.call("plan_upload", {
      account: "work",
      runtime: runtimeId,
      path: "upload.txt",
    })) as { planId: string }
    expect(freshPlan.planId).not.toBe(plannedUpload.planId)
    const freshUpload = (await secondRun.call("upload", { planId: freshPlan.planId })) as {
      state: string
      output: { state: string; bytes: number }
    }
    expect(freshUpload).toMatchObject({ state: "ok", output: { state: "ok", bytes: 14 } })
    expect(second.provider.effects("jupyter.contents.save")).toHaveLength(2)
    expect(second.provider.content(runtimeId, "/content/upload.txt")).toBe("second upload\n")
    await secondRun.registration.dispose()
  })

  test("a declined job plan and a declined upload plan submit no job and write no file", async () => {
    const root = temporary()
    const options = {
      access: "ask-changes",
      accounts: {
        work: { access: "write" },
        ent: {
          backend: "enterprise",
          mode: "interactive",
          access: "write",
          project: "proj",
          region: "us-central1",
          outputBucket: "gs://synthetic-bucket",
          serviceAccount: "runner@proj.iam.gserviceaccount.com",
        },
      },
    }
    const world = openRestartWorld({ root, options })
    const refusals: string[] = []
    const run = await registered(world, options, {
      access: "ask-changes",
      onAsk: (request) => {
        if (request.action === "colab.write" || request.action === "colab.upload") {
          refusals.push(request.action)
          throw new Error("the person declined")
        }
      },
    })
    writeFileSync(
      join(root, "project", "job.ipynb"),
      JSON.stringify({ cells: [{ cell_type: "code", id: "c1", metadata: {}, execution_count: null, outputs: [], source: ["print(1)\n"] }], metadata: {}, nbformat: 4, nbformat_minor: 5 }),
    )
    writeFileSync(join(root, "project", "denied.txt"), "do not upload\n")
    const jobPlan = (await run.call("plan_write", {
      account: "ent",
      action: "job.create",
      params: { notebook: { path: "job.ipynb" }, machine: "e2-standard-4" },
    })) as { planId: string; method: string }
    expect(jobPlan.method).toBe("write")
    const jobFailure = await run.call("write", { planId: jobPlan.planId }).catch((error: unknown) => error)
    expect(jobFailure).toBeInstanceOf(DeclaredFailure)
    expect((jobFailure as DeclaredFailure).data.code).toBe("PERMISSION_DENIED")
    expect(world.fakes.vertex.calls.filter((entry) => entry.method === "createJob")).toHaveLength(0)
    expect(world.fakes.vertex.jobs.size).toBe(0)

    const uploadPlan = (await run.call("plan_upload", {
      account: "work",
      runtime: "oc-denied-runtime",
      path: "denied.txt",
    })) as { planId: string; method: string }
    expect(uploadPlan.method).toBe("upload")
    const uploadFailure = await run.call("upload", { planId: uploadPlan.planId }).catch((error: unknown) => error)
    expect(uploadFailure).toBeInstanceOf(DeclaredFailure)
    expect((uploadFailure as DeclaredFailure).data.code).toBe("PERMISSION_DENIED")
    expect(world.provider.effects("jupyter.contents.save")).toHaveLength(0)
    expect(world.provider.content("oc-denied-runtime", "/content/denied.txt")).toBeUndefined()
    expect(refusals).toEqual(["colab.write", "colab.upload"])
    await run.registration.dispose()
  })

  test("resumes the event cursor across a page boundary, overlapping new events and a restart", async () => {
    const root = temporary()
    const options = { access: "all", accounts: { work: { access: "write" }, personal: { access: "write" } } }
    const first = openRestartWorld({ root, options })
    const ledger = first.deps.ledger
    const seedRun = (runId: string, minute: number) =>
      ledger.putRun({
        runId,
        account: "work",
        backend: "colab",
        runtime: "oc-cursor-runtime",
        cellIds: ["c1"],
        spec: "CPU",
        startedAt: `2026-11-17T08:${String(10 + minute).padStart(2, "0")}:00.000Z`,
        endedAt: `2026-11-17T08:${String(12 + minute).padStart(2, "0")}:00.000Z`,
        state: "ok",
        outputPaths: [],
      })
    await seedRun("run-cursor-1", 0)
    await seedRun("run-cursor-2", 1)
    const firstRun = await registered(first, options, { access: "all" })
    const page1 = (await firstRun.call("events_list", { account: "work", source: "runs", limit: 1 })) as {
      events: { external_id: string }[]
      cursor: string
      more: boolean
      owner: { id: string }
    }
    expect(page1.owner.id).toBe("mailto:work@example.test")
    expect(page1.events.map((event) => event.external_id)).toEqual(["run-cursor-1"])
    expect(page1.more).toBe(true)
    expect(page1.cursor).toEqual(expect.any(String))

    // A new run finishes while the first page's cursor is held: the overlap must neither repeat run-1 nor skip run-2.
    await seedRun("run-cursor-3", 2)
    const page2 = (await firstRun.call("events_list", { account: "work", source: "runs", limit: 1, cursor: page1.cursor })) as {
      events: { external_id: string }[]
      cursor: string
      more: boolean
      gap?: unknown
    }
    expect(page2.events.map((event) => event.external_id)).toEqual(["run-cursor-2"])
    expect(page2.more).toBe(true)
    expect(page2.gap).toBeUndefined()
    const page3 = (await firstRun.call("events_list", { account: "work", source: "runs", limit: 1, cursor: page2.cursor })) as {
      events: { external_id: string }[]
      cursor: string
      more: boolean
      gap?: unknown
    }
    expect(page3.events.map((event) => event.external_id)).toEqual(["run-cursor-3"])
    expect(page3.more).toBe(false)
    expect(page3.gap).toBeUndefined()
    const crossed = await firstRun.call("events_list", { account: "personal", source: "runs", limit: 1, cursor: page2.cursor }).catch((error: unknown) => error)
    expect(crossed).toBeInstanceOf(DeclaredFailure)
    expect((crossed as DeclaredFailure).data.code).toBe("CURSOR_INVALID")
    await firstRun.registration.dispose()

    const second = openRestartWorld({ root, options })
    const secondRun = await registered(second, options, { access: "all" })
    const resumed = (await secondRun.call("events_list", {
      account: "work",
      source: "runs",
      limit: 10,
      cursor: page2.cursor,
    })) as { events: { external_id: string }[]; owner: { id: string }; gap?: unknown }
    expect(resumed.owner.id).toBe("mailto:work@example.test")
    expect(resumed.events.map((event) => event.external_id)).toEqual(["run-cursor-3"])
    expect(resumed.gap).toBeUndefined()
    const drained = (await secondRun.call("events_list", {
      account: "work",
      source: "runs",
      limit: 10,
      cursor: page3.cursor,
    })) as { events: unknown[]; gap?: unknown }
    expect(drained.events).toEqual([])
    expect(drained.gap).toBeUndefined()
    await secondRun.registration.dispose()
  })
})
