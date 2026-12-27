/**
 * F-08 metering: stock OpenCode runs paid consumer runtime and run paths with the contract's unknown-price bound and a
 * fresh forced confirmation, hosted or signed-grant paths stay strictly USD-bounded and refuse, free-tier paths stay
 * usable, Enterprise estimates carry exact microdollar bounds/provenance and never pretend to be measured bills, and
 * post-dispatch uncertainty leaves a reconcilable record.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { loadOptions } from "../../src/options.js"
import { manifest } from "../../src/manifest.js"
import type { Deps } from "../../src/provider/index.js"
import { runTool, type Runner } from "../support/methods.js"
import { fakeDeps } from "../fakes/index.js"
import { ScriptedGcs } from "../fakes/enterprise-gcs.js"
import { ScriptedVertex } from "../fakes/enterprise-vertex.js"
import { prepared, runtimeRecord, tool } from "../fakes/execution-harness.js"
import { ColabError } from "../../src/domain/errors.js"
import { PRICES_AS_OF, PRICES_PROVENANCE, PRICES_SOURCE, createPrices } from "../../src/provider/enterprise/prices.js"

const call = () => ({ sessionID: "ses_metering", agent: "build", messageID: "msg", id: "call", signal: new AbortController().signal })
const ENTERPRISE = { accounts: { work: { backend: "enterprise", mode: "adc", access: "write", project: "proj", region: "us-central1", outputBucket: "gs://results", serviceAccount: "runner@proj.iam.gserviceaccount.com" } } }

const directories: string[] = []
const temporary = (prefix: string) => {
  const directory = mkdtempSync(join(tmpdir(), prefix))
  directories.push(directory)
  return directory
}
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function notebookAt(): { directory: string; path: string } {
  const directory = temporary("colab-metering-")
  const path = join(directory, "analysis.ipynb")
  writeFileSync(
    path,
    JSON.stringify({
      nbformat: 4,
      nbformat_minor: 5,
      metadata: { kernelspec: { name: "python3", language: "python" } },
      cells: [{ cell_type: "code", id: "c1", metadata: {}, execution_count: null, outputs: [], source: ["print(1)"] }],
    }),
  )
  return { directory, path }
}

function enterpriseSetup(options: unknown = ENTERPRISE, directory?: string) {
  const { deps: base, fakes } = fakeDeps({ options, ...(directory !== undefined ? { directory } : {}) })
  const vertex = new ScriptedVertex(fakes.clock)
  const gcs = new ScriptedGcs()
  const deps: Deps = { ...base, vertex, gcs }
  const runner: Runner = { deps }
  return { deps, fakes, vertex, gcs, runner }
}

describe("manifest and exact microdollar rates", () => {
  it("marks write and run commits with effect ask and keeps the paid source declarations free", () => {
    expect(manifest.methods.write?.effect).toBe("ask")
    expect(manifest.methods.run?.effect).toBe("ask")
    for (const source of manifest.sources) expect(source.cost).toEqual({ class: "free" })
  })

  it("refuses caps, ceilings and rates that are not whole microdollar amounts", () => {
    expect(() => loadOptions({ maxJobUsd: 5.0000001 })).toThrow(/microdollar/i)
    expect(() => loadOptions({ maxJobUsdCeiling: 50.0000001 })).toThrow(/microdollar/i)
    expect(() => loadOptions({ rates: { "e2-standard-4": 0.0000001 } })).toThrow(/microdollar/i)
    expect(() => loadOptions({ accounts: { work: { backend: "enterprise", budget: { enterpriseUsdDaily: 0.0000001 } } } })).toThrow(/microdollar/i)
  })

  it("marks the bundled price table as explicitly unverified with no fabricated source or retrieval date", () => {
    expect(PRICES_AS_OF).toBe("unverified")
    expect(PRICES_SOURCE).not.toMatch(/https?:|fetched|2026-11-17/i)
    expect(PRICES_SOURCE).toContain("no pricing source artifact")
    expect(PRICES_PROVENANCE).toMatchObject({ status: "unverified", verified: false })
    expect(createPrices({ options: { rates: undefined } }).verified).toBe(false)
  })
})

describe("paid consumer runtime and run paths", () => {
  it("previews runtime.create with an unknown-price bound and commits it on stock OpenCode", async () => {
    const { deps, fakes } = fakeDeps({ options: { access: "all", automation: "on", accounts: { work: { access: "write" } } } })
    fakes.colab.tier = "SUBSCRIPTION_TIER_PRO"
    const runner: Runner = { deps }
    const planned = (await runTool("plan", { action: "runtime.create", account: "work", params: { spec: { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" } } }, call(), runner)) as { plan: unknown; preview: Record<string, any>; cost: Record<string, any> }
    expect(planned.cost).toEqual({ kind: "unknown", unit: "runtime-hours", limit: 4, note: expect.stringMatching(/no consumer compute price/i) })
    expect(planned.preview.cost).toMatchObject({
      class: "metered",
      basis: "unknown",
      payable: true,
      measured: false,
      settled: false,
      ceiling: null,
      pricing: { status: "unknown", ratesKnown: false, source: null, asOf: null },
      bound: { unit: "runtime-hours", maxHours: 4, enforceable: false },
    })
    expect(planned.preview.cost).not.toHaveProperty("refusal")
    expect(JSON.stringify(planned)).not.toMatch(/"usd(?:_micros)?":0/)
    fakes.colab.calls.length = 0
    const committed = (await runTool("write", { plan: planned.plan }, call(), runner)) as { state: string; result: Record<string, any>; cost: Record<string, any> }
    expect(committed.state).toBe("ok")
    expect(committed.cost).toEqual(planned.cost)
    expect(committed.result).toMatchObject({ state: "ready", costStatus: "estimate-unsettled", cost: { payable: true, basis: "unknown" } })
    expect(JSON.stringify(committed)).not.toMatch(/"usd(?:_micros)?":0/)
    expect(fakes.colab.calls.filter((entry) => entry.method === "createRuntime")).toHaveLength(1)
    expect(fakes.ledger.runtimes.size).toBe(1)
  })

  it("refuses runtime.create and run on a hosted or signed-grant path before dispatch", async () => {
    const { deps, fakes } = fakeDeps({ options: { access: "all", accounts: { work: { access: "write" } } } })
    fakes.colab.tier = "SUBSCRIPTION_TIER_PRO"
    const hosted: Runner = { deps, spendAuthority: "host" }
    const planned = await runTool("plan", { action: "runtime.create", account: "work", params: { spec: { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" } } }, call(), hosted)
    expect(planned).toMatchObject({ state: "refused", error: "INPUT_INVALID", message: expect.stringContaining("hosted or signed-grant path refused") })
    expect((planned as { next: string }).next).toContain("Do not retry")
    expect(fakes.colab.calls.filter((entry) => entry.method === "createRuntime")).toHaveLength(0)
    expect(fakes.ledger.runtimes.size).toBe(0)
    const { deps: runDeps, fakes: runFakes, runtime, record: hostedRecord } = await prepared({ directory: temporary("colab-metering-host-run-"), record: runtimeRecord({ tier: "SUBSCRIPTION_TIER_PRO" }) })
    const refused = await runTool("plan_run", { runtime: hostedRecord.id, code: "print(1)" }, call(), { deps: runDeps, spendAuthority: "host" })
    expect(refused).toMatchObject({ state: "refused", error: "INPUT_INVALID", message: expect.stringContaining("hosted or signed-grant path refused") })
    expect(runtime.calls).toHaveLength(0)
    expect(runFakes.colab.calls).toHaveLength(0)
  })

  it("keeps a durable uncertain runtime reservation when the free create answer is lost", async () => {
    const { deps, fakes } = fakeDeps({ options: { access: "all", accounts: { work: { access: "write" } } } })
    fakes.colab.tier = "SUBSCRIPTION_TIER_FREE"
    const runner: Runner = { deps }
    const planned = (await runTool("plan", { action: "runtime.create", account: "work", params: { spec: { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" } } }, call(), runner)) as { plan: unknown }
    fakes.colab.failNextCreate = new ColabError("UNAVAILABLE", "The create's answer was lost.")
    const failed = await runTool("write", { plan: planned.plan }, call(), runner)
    expect(failed).toMatchObject({ state: "failed", error: "UNAVAILABLE", message: expect.stringContaining("outcome is uncertain"), next: expect.stringContaining("Do not retry automatically") })
    const records = await fakes.ledger.listRuntimes({ account: "work" })
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ state: "creating", tier: "SUBSCRIPTION_TIER_FREE", uncertain: { code: "UNAVAILABLE" } })
    expect(fakes.colab.calls.filter((entry) => entry.method === "createRuntime")).toHaveLength(1)
  })

  it("gives no-retry guidance when the provider cancels a dispatched runtime create", async () => {
    const { deps, fakes } = fakeDeps({ options: { access: "all", accounts: { work: { access: "write" } } } })
    fakes.colab.tier = "SUBSCRIPTION_TIER_FREE"
    const runner: Runner = { deps }
    const planned = (await runTool("plan", { action: "runtime.create", account: "work", params: { spec: { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" } } }, call(), runner)) as { plan: unknown }
    fakes.colab.failNextCreate = new ColabError("CANCELLED", "The call was stopped before it finished.")
    const failed = await runTool("write", { plan: planned.plan }, call(), runner)
    expect(failed).toMatchObject({ state: "failed", error: "UNAVAILABLE", next: expect.stringContaining("Do not retry automatically") })
    expect((failed as { next: string }).next).not.toContain("Call it again")
    const records = await fakes.ledger.listRuntimes({ account: "work" })
    expect(records[0]).toMatchObject({ state: "creating", uncertain: { code: "CANCELLED" } })
  })

  it("treats a post-dispatch kernel death as uncertain with no retry advice", async () => {
    const { deps, fakes, record, runtime } = await prepared({ directory: temporary("colab-metering-kernel-") })
    runtime.openSession = async (_target, input) => {
      const session = { id: "session-1", name: input.name, path: input.path, kernelId: "kernel-1" }
      return {
        session,
        async *execute() {
          yield { parentMsgId: "m1", msgType: "stream", content: { name: "stdout", text: "partial\n" } }
        },
        async interrupt() {},
        async restart() {},
        async watchdog() {},
        async close() {},
      } as never
    }
    const answer = await tool(deps, "run", { runtime: record.id, code: "print(1)", wait: 10 }).result
    expect(answer).toMatchObject({ state: "failed", error: "UNAVAILABLE", message: expect.stringContaining("kernel") })
    expect((answer as { next: string }).next).toContain("Do not retry automatically")
    expect(JSON.stringify(answer)).not.toContain("Rerun")
    const runs = await fakes.ledger.listRuns({ account: "default" })
    expect(runs[0]).toMatchObject({ state: "failed", errorCode: "KERNEL_DIED", costStatus: "uncertain" })
  })

  it("runs a paid runtime and an unverified legacy runtime with an unknown-price bound on stock OpenCode", async () => {
    for (const record of [runtimeRecord({ tier: "SUBSCRIPTION_TIER_PRO" }), runtimeRecord({ tier: undefined })]) {
      const { deps, fakes, runtime } = await prepared({ directory: temporary("colab-metering-run-"), record })
      runtime.script = () => [{ msgType: "stream", content: { name: "stdout", text: "ok\n" } }, { msgType: "status", content: { execution_state: "idle" } }]
      const answer = (await tool(deps, "run", { runtime: record.id, code: "print(1)", wait: 10 }).result) as Record<string, any>
      expect(answer).toMatchObject({
        state: "ok",
        costStatus: "estimate-unsettled",
        cost: { kind: "unknown", unit: "seconds", limit: 21_600, note: expect.stringMatching(/no consumer compute price/i) },
        usage: { unit: "runtime-hours", measured: true, charged: true, settled: true },
      })
      expect(answer.output.cost).toMatchObject({ class: "metered", basis: "unknown", payable: true, pricing: { status: "unknown" } })
      expect(JSON.stringify(answer)).not.toMatch(/"usd(?:_micros)?":0/)
      expect(runtime.calls.length).toBeGreaterThan(0)
      const runs = await fakes.ledger.listRuns({ account: "default" })
      expect(runs[0]).toMatchObject({ state: "ok", costStatus: "estimate-unsettled" })
    }
  })

  it("keeps the free tier usable and reports free cost with measured elapsed usage", async () => {
    const { deps, fakes, record, runtime } = await prepared({ directory: temporary("colab-metering-free-") })
    runtime.script = () => [{ msgType: "stream", content: { name: "stdout", text: "ok\n" } }, { msgType: "status", content: { execution_state: "idle" } }]
    const answer = await tool(deps, "run", { runtime: record.id, code: "print(1)", wait: 10 }).result
    expect(answer).toMatchObject({
      state: "ok",
      costStatus: "free",
      measured: false,
      cost: { usd_micros: 0, kind: "bound" },
      usage: { unit: "runtime-hours", measured: true, charged: false, settled: true },
    })
    expect((answer as { output: { cost: unknown } }).output.cost).toMatchObject({ class: "free", basis: "free-tier", payable: true })
    expect(JSON.stringify((answer as { output: { cost: unknown } }).output.cost)).not.toContain('"usd"')
    const runs = await fakes.ledger.listRuns({ account: "default" })
    expect(runs[0]).toMatchObject({ state: "ok", costStatus: "free" })
    expect(runs[0]!.measuredSeconds).toEqual(expect.any(Number))
  })

  it("marks a post-dispatch stream failure as uncertain and does not invite a retry", async () => {
    const { deps, fakes, record, runtime } = await prepared({ directory: temporary("colab-metering-uncertain-") })
    runtime.script = () => {
      throw new Error("the kernel channel dropped")
    }
    const answer = await tool(deps, "run", { runtime: record.id, code: "print(1)", wait: 10 }).result
    expect(answer).toMatchObject({ state: "failed", error: "UNAVAILABLE", message: expect.stringContaining("uncertain") })
    expect((answer as { next: string }).next).toContain("Do not retry automatically")
    const runs = await fakes.ledger.listRuns({ account: "default" })
    expect(runs[0]).toMatchObject({ state: "failed", costStatus: "uncertain" })
  })
})

describe("Enterprise estimates, revalidation and uncertainty", () => {
  it("shows exact micro bounds, provenance and estimate status in preview, result and ledger", async () => {
    const { directory, path } = notebookAt()
    const { runner, fakes } = enterpriseSetup(ENTERPRISE, directory)
    const planned = (await runTool("plan", { action: "job.create", account: "work", params: { notebook: { path } } }, call(), runner)) as { plan: unknown; preview: Record<string, any>; cost: Record<string, any> }
    expect(planned.preview.cost).toMatchObject({
      class: "metered",
      basis: "list-price-estimate",
      measured: false,
      settled: false,
      chargeStatus: "unsettled",
      currency: "USD",
      pricing: { status: "unverified", verified: false, evidence: expect.stringContaining("no pricing source artifact"), source: expect.stringContaining("unverified"), asOf: "unverified", region: "us-central1" },
      estimate: { usdPerHourMicros: 220235, usdMicros: 220235 },
      bound: { usdMicros: 220235, guaranteedUpperBound: false },
      cap: { usdMicros: 5_000_000 },
      ceiling: { usdMicros: 50_000_000 },
    })
    expect(planned.preview.cost).not.toHaveProperty("usd")
    expect(planned.preview.cost).not.toHaveProperty("cost")
    expect(planned.preview.cost.unknown).toContain("Google's actual billed amount")
    expect(planned.preview.cost.estimate.usd).toBeGreaterThan(0)
    const committed = (await runTool("write", { plan: planned.plan }, call(), runner)) as { state: string; result: Record<string, any>; cost: Record<string, any> }
    expect(committed).toMatchObject({
      state: "ok",
      result: { estimateUsd: 0.22, estimateUsdMicros: 220235, pricesSource: expect.stringContaining("unverified"), pricesAsOf: "unverified", costStatus: "estimate-unsettled", measured: false, cost: { measured: false, settled: false, chargeStatus: "unsettled", billed: false } },
      cost: { kind: "bound", usd_micros: 5_000_000 },
    })
    expect(JSON.stringify(committed.result.cost)).not.toMatch(/"usd":0(?:[,}])/)
    expect(await fakes.ledger.getRun((committed.result.job as string).split("/").at(-1)!)).toMatchObject({ estimatedUsd: 0.220235, estimatedUsdMicros: 220235, pricesAsOf: "unverified", costStatus: "estimate-unsettled" })
  })

  it("revalidates the cap against the current ceiling before dispatch", async () => {
    const { directory, path } = notebookAt()
    const { deps, runner, vertex } = enterpriseSetup(ENTERPRISE, directory)
    const planned = (await runTool("plan", { action: "job.create", account: "work", params: { notebook: { path }, maxUsd: 10 } }, call(), runner)) as { plan: unknown }
    const tight: Deps = { ...deps, options: { ...deps.options, maxJobUsdCeiling: 5 } }
    const refused = await runTool("write", { plan: planned.plan }, call(), { deps: tight })
    expect(refused).toMatchObject({ state: "refused", error: "BUDGET_EXCEEDED", message: expect.stringContaining("current maxJobUsdCeiling") })
    expect(vertex.jobBodies).toHaveLength(0)
  })

  it("keeps the reservation and marks the charge uncertain when the create answer is lost", async () => {
    const { directory, path } = notebookAt()
    const { runner, vertex, fakes } = enterpriseSetup(ENTERPRISE, directory)
    const planned = (await runTool("plan", { action: "job.create", account: "work", params: { notebook: { path } } }, call(), runner)) as { plan: unknown; preview: { jobId: string } }
    vertex.failNextCreate = new ColabError("UNAVAILABLE", "The create's answer was lost.")
    const refused = await runTool("write", { plan: planned.plan }, call(), runner)
    expect(refused).toMatchObject({ state: "failed", error: "UNAVAILABLE", message: expect.stringContaining("outcome is uncertain"), next: expect.stringContaining("Do not retry automatically") })
    expect(await fakes.ledger.getRun(planned.preview.jobId)).toMatchObject({ state: "running", errorCode: "UNCERTAIN", costStatus: "estimate-unsettled" })
  })

  it("does not pass through a provider UNCERTAIN or CANCELLED create with retry advice", async () => {
    for (const code of ["UNCERTAIN", "CANCELLED"] as const) {
      const { directory, path } = notebookAt()
      const { runner, vertex, fakes } = enterpriseSetup(ENTERPRISE, directory)
      const planned = (await runTool("plan", { action: "job.create", account: "work", params: { notebook: { path } } }, call(), runner)) as { plan: unknown; preview: { jobId: string } }
      vertex.failNextCreate = new ColabError(code, "The job create's answer was lost.", { next: "colab_jobs lists the account's jobs before planning again." })
      const failed = await runTool("write", { plan: planned.plan }, call(), runner)
      expect(failed).toMatchObject({ state: "failed", error: "UNAVAILABLE", next: expect.stringContaining("Do not retry automatically") })
      expect((failed as { next: string }).next).not.toMatch(/planning again|Call it again/)
      expect(await fakes.ledger.getRun(planned.preview.jobId)).toMatchObject({ state: "running", errorCode: "UNCERTAIN" })
    }
  })

  it("revalidates the regional price in the account region instead of falling back to us-central1", async () => {
    const { directory, path } = notebookAt()
    const regional = {
      accounts: { work: { ...ENTERPRISE.accounts.work, region: "europe-west4" } },
      rates: { "e2-standard-4": 0.3, disk: 0.0004 },
    }
    const { deps, runner, vertex } = enterpriseSetup(regional, directory)
    const planned = (await runTool("plan", { action: "job.create", account: "work", params: { notebook: { path } } }, call(), runner)) as { plan: unknown; preview: Record<string, any> }
    expect(planned.preview.cost).toMatchObject({ bound: { usdMicros: 340000 }, pricing: { region: "us-central1" } })
    const withoutRates: Deps = { ...deps, options: { ...deps.options, rates: undefined } }
    const refused = await runTool("write", { plan: planned.plan }, call(), { deps: withoutRates })
    expect(refused).toMatchObject({ state: "refused", error: "PLAN_INVALID", message: expect.stringContaining("price of this compute") })
    expect(vertex.jobBodies).toHaveLength(0)
  })

  it("gives schedule create, update and resume structured estimates and checks the update budget", async () => {
    const { directory, path } = notebookAt()
    const { runner, vertex, fakes } = enterpriseSetup(ENTERPRISE, directory)
    const created = (await runTool("plan", { action: "schedule.create", account: "work", params: { notebook: { path }, displayName: "nightly", cron: "0 9 * * *", maxRunCount: 3 } }, call(), runner)) as { plan: unknown; cost: Record<string, any>; preview: Record<string, any> }
    expect(created.preview.cost).toMatchObject({ basis: "list-price-estimate", measured: false, settled: false, totals: { perRunUsdMicros: 220235, totalUsdMicros: 660705, totalRuns: 3 } })
    expect(created.preview.cost).toMatchObject({ perRunUsd: 0.22, runsPerMonth: 3, totalRuns: 3 })
    const committed = (await runTool("write", { plan: created.plan }, call(), runner)) as { state: string; result: Record<string, any>; cost: Record<string, any> }
    expect(committed).toMatchObject({ state: "ok", result: { costStatus: "estimate-unsettled", measured: false, cost: { measured: false, settled: false } }, cost: { kind: "bound", usd_micros: 660_705 } })
    const name = `projects/proj/locations/us-central1/schedules/${(committed.result.id as string)}`
    expect(vertex.schedules.has(name)).toBe(true)
    expect(await fakes.ledger.getScheduleReservation(created.preview.scheduleToken)).toMatchObject({ state: "created", schedule: name })
    fakes.budget.verdict = "refuse"
    const update = await runTool("plan", { action: "schedule.update", account: "work", params: { schedule: committed.result.id, maxRunCount: 5 } }, call(), runner)
    expect(update).toMatchObject({ state: "refused", error: "BUDGET_EXCEEDED" })
    fakes.budget.verdict = "ok"
    const paused = await runTool("plan", { action: "schedule.update", account: "work", params: { schedule: committed.result.id, maxRunCount: 5 } }, call(), runner) as { plan: unknown; preview: Record<string, any>; cost: Record<string, any> }
    expect(paused.preview.cost).toMatchObject({ basis: "list-price-estimate", measured: false, kind: "schedule.update" })
    vertex.schedules.set(name, { ...vertex.schedules.get(name)!, state: "PAUSED" })
    const resumed = await runTool("plan", { action: "schedule.resume", account: "work", params: { schedule: committed.result.id } }, call(), runner) as { plan: unknown; preview: Record<string, any>; cost: Record<string, any> }
    expect(resumed.preview.cost).toMatchObject({ basis: "list-price-estimate", measured: false, kind: "schedule.resume" })
    const resumedCommit = await runTool("write", { plan: resumed.plan }, call(), runner)
    expect(resumedCommit).toMatchObject({ state: "ok", result: { costStatus: "estimate-unsettled", measured: false } })
  })

  it("records a durable uncertain reservation when schedule create reconciliation fails or finds nothing", async () => {
    for (const mode of ["failed-list", "empty-list"] as const) {
      const { directory, path } = notebookAt()
      const { runner, vertex, fakes } = enterpriseSetup(ENTERPRISE, directory)
      const planned = (await runTool("plan", { action: "schedule.create", account: "work", params: { notebook: { path }, displayName: "nightly", cron: "0 9 * * *", maxRunCount: 3 } }, call(), runner)) as { plan: unknown; preview: { scheduleToken: string } }
      vertex.failNextScheduleCreate = new ColabError("CANCELLED", "The call was stopped before the create's answer.", {
        next: "Call it again if you still need the result.",
      })
      if (mode === "failed-list") {
        vertex.listSchedules = async () => {
          throw new ColabError("UNAVAILABLE", "The schedule lookup failed.")
        }
      }
      const failed = await runTool("write", { plan: planned.plan }, call(), runner)
      expect(failed).toMatchObject({ state: "failed", error: "UNAVAILABLE", next: expect.stringContaining("Do not retry automatically") })
      expect((failed as { next: string }).next).not.toMatch(/planning again|Call it again/)
      expect(vertex.scheduleBodies).toHaveLength(1)
      expect(await fakes.ledger.getScheduleReservation(planned.preview.scheduleToken)).toMatchObject({ state: "uncertain", errorCode: "CANCELLED" })
    }
  })
})
