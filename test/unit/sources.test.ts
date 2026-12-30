import { describe, expect, test } from "vitest"
import { checkOutput } from "@we-the-rebel-alliance/plugin-contract/outputs"
import { RegisterError } from "@we-the-rebel-alliance/plugin-contract/register"
import { listRuns } from "../../src/sources/runs.js"
import { manifest } from "../../src/manifest.js"
import { readRuntimes } from "../../src/sources/runtimes.js"
import { readJobs } from "../../src/sources/jobs.js"
import { readSchedules } from "../../src/sources/schedules.js"
import { readSpecs } from "../../src/sources/specs.js"
import { readUsage } from "../../src/sources/usage.js"
import { localOwnerOf } from "../../src/provider/owner.js"
import type { RunRecord, RuntimeRecord } from "../../src/provider/ports.js"
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import { FakeClock, FakeColabApi, MemoryLedger, fakeDeps } from "../fakes/index.js"
import { ScriptedVertex } from "../fakes/enterprise-vertex.js"

const OWNER = localOwnerOf("runner", "fixture")

const runtime = (id: string, account: string): RuntimeRecord => ({
  id,
  account,
  backend: "colab",
  spec: { variant: "VARIANT_GPU", shape: "SHAPE_STANDARD", accelerator: "T4" },
  createdAt: "2026-11-21T08:00:00.000Z",
  nonce: "0123456789abcdef0123456789abcdef",
  keep: ["/content/outputs/**"],
  lease: { releaseAfterIdleMinutes: 20, maxHours: 4 },
  state: "ready",
})

const run = (runId: string, account: string, runtimeId: string, name = "analysis.ipynb", endedAt = "2026-11-21T08:12:30.000Z"): RunRecord => ({
  runId,
  account,
  backend: "colab",
  state: "ok",
  runtime: runtimeId,
  spec: "T4 GPU",
  startedAt: "2026-11-21T08:10:00.000Z",
  endedAt,
  cellIds: ["cell-1"],
  outputPaths: [],
  notebook: name,
})

describe("colab.runs", () => {
  test("a page is oldest first, hashed and carries a bound cursor", async () => {
    const clock = new FakeClock(new Date("2026-11-21T09:00:00.000Z"))
    const ledger = new MemoryLedger(clock)
    await ledger.putRuntime(runtime("oc-work", "work"))
    await ledger.putRun(run("run-1", "work", "oc-work"))
    await ledger.putRun(run("run-2", "work", "oc-work"))
    const page = await listRuns({ ledger, clock, ledgerDays: 90 }, "work", OWNER, { limit: 100 })
    expect(page.source).toBe("runs")
    expect(page.account).toBe("work")
    expect(page.events).toHaveLength(2)
    expect(page.events.map((event) => event.external_id)).toEqual(["run-1", "run-2"])
    expect(page.events[0]!.kind).toBe("x-colab/run")
    expect(page.events[0]!.ids).toEqual({ runId: "run-1", runtime: "oc-work", notebook: "analysis.ipynb" })
    expect(page.events[0]!.hash).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(page.trust).toBe("untrusted")
    expect(page.more).toBe(false)
    expect(typeof page.cursor).toBe("string")
  })

  test("two runs that share endedAt cross a limit-1 page boundary once each", async () => {
    const clock = new FakeClock(new Date("2026-11-21T09:00:00.000Z"))
    const ledger = new MemoryLedger(clock)
    await ledger.putRuntime(runtime("oc-work", "work"))
    // Put them in ledger order; both finish at the same instant, so a timestamp-only cursor would skip run-2.
    await ledger.putRun(run("run-1", "work", "oc-work"))
    await ledger.putRun(run("run-2", "work", "oc-work"))
    const first = await listRuns({ ledger, clock, ledgerDays: 90 }, "work", OWNER, { limit: 1 })
    expect(first.events.map((event) => event.external_id)).toEqual(["run-1"])
    expect(first.more).toBe(true)
    const second = await listRuns({ ledger, clock, ledgerDays: 90 }, "work", OWNER, { limit: 1, cursor: first.cursor })
    expect(second.events.map((event) => event.external_id)).toEqual(["run-2"])
    const ids = [...first.events, ...second.events].map((event) => event.external_id)
    expect(ids).toEqual(["run-1", "run-2"])
    expect(new Set(ids).size).toBe(ids.length)
    expect(first.events.some((event) => second.events.some((other) => other.external_id === event.external_id))).toBe(false)
  })

  test("since is kept on every page and a late-recorded run before it never appears", async () => {
    const clock = new FakeClock(new Date("2026-11-21T09:00:00.000Z"))
    const ledger = new MemoryLedger(clock)
    await ledger.putRuntime(runtime("oc-work", "work"))
    await ledger.putRun(run("run-1", "work", "oc-work", "a.ipynb", "2026-11-21T08:35:00.000Z"))
    await ledger.putRun(run("run-2", "work", "oc-work", "b.ipynb", "2026-11-21T08:40:00.000Z"))
    const since = Date.parse("2026-11-21T08:30:00.000Z")
    const first = await listRuns({ ledger, clock, ledgerDays: 90 }, "work", OWNER, { limit: 1, since })
    expect(first.events.map((event) => event.external_id)).toEqual(["run-1"])
    expect(first.more).toBe(true)
    // Recorded between the pages, but it ended before the since floor: it must not appear.
    await ledger.putRun(run("late", "work", "oc-work", "old.ipynb", "2026-11-21T08:20:00.000Z"))
    const second = await listRuns({ ledger, clock, ledgerDays: 90 }, "work", OWNER, { limit: 1, cursor: first.cursor })
    expect(second.events.map((event) => event.external_id)).toEqual(["run-2"])
    const third = await listRuns({ ledger, clock, ledgerDays: 90 }, "work", OWNER, { limit: 1, cursor: second.cursor })
    expect(third.events).toEqual([])
    const ids = [...first.events, ...second.events, ...third.events].map((event) => event.external_id)
    expect(ids).toEqual(["run-1", "run-2"])
    expect(new Set(ids).size).toBe(ids.length)
    expect(first.events.some((event) => Date.parse(event.occurred_at) < since)).toBe(false)
    expect(second.events.some((event) => Date.parse(event.occurred_at) < since)).toBe(false)
  })

  test("a cursor from another account is CURSOR_INVALID, and a reset ledger answers one gap", async () => {
    const clock = new FakeClock(new Date("2026-11-21T09:00:00.000Z"))
    const ledger = new MemoryLedger(clock)
    await ledger.putRuntime(runtime("oc-work", "work"))
    await ledger.putRun(run("run-1", "work", "oc-work"))
    const page = await listRuns({ ledger, clock, ledgerDays: 90 }, "work", OWNER, { limit: 100 })
    await expect(listRuns({ ledger, clock, ledgerDays: 90 }, "personal", OWNER, { limit: 100, cursor: page.cursor })).rejects.toMatchObject({ refusal: { code: "CURSOR_INVALID" } })

    const fresh = new MemoryLedger(clock)
    const reset = await listRuns({ ledger: fresh, clock, ledgerDays: 90 }, "work", OWNER, { limit: 100, cursor: page.cursor })
    expect(reset.gap).toEqual({ reason: "expired", since: JSON.parse(Buffer.from(page.cursor, "base64url").toString("utf8")).t })
    const next = await listRuns({ ledger: fresh, clock, ledgerDays: 90 }, "work", OWNER, { limit: 100, cursor: reset.cursor })
    expect(next.gap).toBeUndefined()
  })

  test("a secret-shaped title is refused, not delivered", async () => {
    const clock = new FakeClock(new Date("2026-11-21T09:00:00.000Z"))
    const ledger = new MemoryLedger(clock)
    await ledger.putRuntime(runtime("oc-work", "work"))
    await ledger.putRun(run("run-1", "work", "oc-work", ["sk", "abcdefghijklmnopqrstuvwxyz012345"].join("-")))
    const page = await listRuns({ ledger, clock, ledgerDays: 90 }, "work", OWNER, { limit: 100 })
    expect(page.events).toHaveLength(0)
    expect(page.refused?.[0]).toMatchObject({ external_id: "run-1", reason: "secret" })
  })

  test("a malformed cursor is refused rather than restarted", async () => {
    const clock = new FakeClock()
    const ledger = new MemoryLedger(clock)
    await expect(listRuns({ ledger, clock, ledgerDays: 90 }, "work", OWNER, { limit: 100, cursor: "not-a-cursor" })).rejects.toBeInstanceOf(RegisterError)
  })
})

describe("Decision 0091 event mappings", () => {
  test("colab.runs emits x-colab/run with runtime, run and notebook ids and actions map them", () => {
    const mapped = manifest.actions.filter((action) => action.appliesTo?.events !== undefined)
    expect(mapped.map((action) => action.id).sort()).toEqual(["colab.cancel", "colab.download", "colab.run", "colab.upload"])
    for (const action of mapped) {
      const properties = (action.input as { properties?: Record<string, unknown> }).properties ?? {}
      for (const binding of action.appliesTo?.events ?? []) {
        expect(binding.kind, action.id).toBe("x-colab/run")
        for (const field of Object.keys(binding.input)) {
          expect(properties, `${action.id}.${field}`).toHaveProperty(field)
        }
      }
    }
    expect(manifest.sources.find((source) => source.id === "colab.runs")).toMatchObject({ reads: "x-colab/run" })
  })
})

describe("colab.runtimes", () => {
  test("is a table with the plugin's own runtimes marked", async () => {
    const clock = new FakeClock(new Date("2026-11-21T09:00:00.000Z"))
    const ledger = new MemoryLedger(clock)
    await ledger.putRuntime(runtime("oc-work", "work"))
    const colab = new FakeColabApi()
    colab.runtimes.set("oc-work", { name: "runtimes/oc-work", spec: runtime("oc-work", "work").spec })
    colab.runtimes.set("someone-else", { name: "runtimes/someone-else", spec: { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" } })
    const snapshot = await readRuntimes(
      { colab, vertex: { listRuntimes: async () => [] } as never, ledger, prices: { usdPerHour: () => undefined } as never, clock },
      { alias: "work", backend: "colab", mode: "interactive", access: "write", drive: true, runAsUser: false },
      new AbortController().signal,
    )
    expect(snapshot.trust).toBe("untrusted")
    const checked = checkOutput("table", snapshot.data)
    expect(checked.ok, checked.ok ? "" : checked.problems.join("; ")).toBe(true)
    const rows = snapshot.data.rows as readonly Record<string, unknown>[]
    expect(rows.find((row) => row.id === "oc-work")).toMatchObject({ ours: true, backend: "colab" })
    expect(rows.find((row) => row.id === "someone-else")).toMatchObject({ ours: false })
  })

  test("more rows than the bound is TOO_LARGE", async () => {
    const clock = new FakeClock()
    const colab = new FakeColabApi()
    for (let index = 0; index < 101; index++) colab.runtimes.set(`r${index}`, { name: `runtimes/r${index}`, spec: { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" } })
    await expect(
      readRuntimes(
        { colab, vertex: { listRuntimes: async () => [] } as never, ledger: new MemoryLedger(clock), prices: { usdPerHour: () => undefined } as never, clock },
        { alias: "work", backend: "colab", mode: "interactive", access: "write", drive: true, runAsUser: false },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ refusal: { code: "TOO_LARGE" } })
  })
})

const sourceCall = (account: string): MethodCall =>
  ({
    sessionID: "ses_source",
    agent: "build",
    messageID: "msg_source",
    id: "call_source",
    signal: new AbortController().signal,
    account,
  }) as unknown as MethodCall

const enterpriseAccount = {
  alias: "work",
  backend: "enterprise" as const,
  mode: "adc" as const,
  access: "write" as const,
  drive: false,
  project: "proj",
  region: "us-central1",
  runAsUser: false,
}

const consumerAccount = { alias: "work", backend: "colab" as const, mode: "interactive" as const, access: "write" as const, drive: true, runAsUser: false }

describe("colab.jobs", () => {
  test("is a table of Enterprise jobs with compute, schedule and error, newest first", async () => {
    const options = { access: "all", accounts: { work: { backend: "enterprise", mode: "adc", project: "proj", region: "us-central1" } } }
    const { deps, fakes } = fakeDeps({ options })
    fakes.clock.current = new Date("2026-11-21T09:00:00.000Z")
    const vertex = new ScriptedVertex(fakes.clock)
    vertex.putJob({ name: "projects/proj/locations/us-central1/notebookExecutionJobs/old", displayName: "old", state: "JOB_STATE_SUCCEEDED", createTime: "2026-11-10T09:00:00Z", updateTime: "2026-11-10T10:00:00Z" })
    vertex.putJob({ name: "projects/proj/locations/us-central1/notebookExecutionJobs/new", displayName: "new", state: "JOB_STATE_FAILED", createTime: "2026-11-17T09:00:00Z", updateTime: "2026-11-17T09:30:00Z", machineType: "e2-standard-4", acceleratorType: "NVIDIA_TESLA_T4", schedule: "projects/proj/locations/us-central1/schedules/7", error: "boom" })
    const snapshot = await readJobs({ ...deps, vertex }, enterpriseAccount, sourceCall("work"))
    expect(snapshot.trust).toBe("untrusted")
    expect(snapshot.asOf).toBe("2026-11-21T09:00:00.000Z")
    const checked = checkOutput("table", snapshot.data)
    expect(checked.ok, checked.ok ? "" : checked.problems.join("; ")).toBe(true)
    const rows = snapshot.data.rows as readonly Record<string, unknown>[]
    expect(rows.map((row) => row.id)).toEqual(["new", "old"])
    expect(rows[0]).toMatchObject({ displayName: "new", state: "JOB_STATE_FAILED", compute: "e2-standard-4 + T4", schedule: "7", error: "boom" })
    expect(snapshot.data.truncated).toBeUndefined()
  })
})

describe("colab.schedules", () => {
  test("is a table of Enterprise schedules with cron, next run and worst-case cost", async () => {
    const options = { access: "all", accounts: { work: { backend: "enterprise", mode: "adc", project: "proj", region: "us-central1" } } }
    const { deps, fakes } = fakeDeps({ options })
    fakes.clock.current = new Date("2026-11-21T09:00:00.000Z")
    const vertex = new ScriptedVertex(fakes.clock)
    vertex.schedules.set("projects/proj/locations/us-central1/schedules/1", {
      name: "projects/proj/locations/us-central1/schedules/1",
      displayName: "nightly",
      cron: "0 9 * * *",
      state: "ACTIVE",
      startedRunCount: 2,
      maxRunCount: 10,
      jobRequest: { notebookExecutionJob: { executionTimeout: "3600s", customEnvironmentSpec: { machineSpec: { machineType: "e2-standard-4" } } } },
    } as never)
    const snapshot = await readSchedules({ ...deps, vertex }, enterpriseAccount, sourceCall("work"))
    expect(snapshot.trust).toBe("untrusted")
    const checked = checkOutput("table", snapshot.data)
    expect(checked.ok, checked.ok ? "" : checked.problems.join("; ")).toBe(true)
    const rows = snapshot.data.rows as readonly Record<string, unknown>[]
    expect(rows[0]).toMatchObject({ id: "1", displayName: "nightly", cron: "0 9 * * *", state: "ACTIVE", runsStarted: 2, maxRunCount: 10, worstCaseUsdPerRun: 0.22 })
    expect(typeof rows[0]!.nextRun).toBe("string")
    expect(snapshot.data.truncated).toBeUndefined()
  })
})

describe("colab.specs", () => {
  test("is a table of consumer runtime specs with the allow-list verdict", async () => {
    const options = { access: "all", accounts: { work: { access: "write" } } }
    const { deps, fakes } = fakeDeps({ options })
    fakes.clock.current = new Date("2026-11-21T09:00:00.000Z")
    const snapshot = await readSpecs(deps, consumerAccount, sourceCall("work"))
    expect(snapshot.trust).toBe("untrusted")
    const checked = checkOutput("table", snapshot.data)
    expect(checked.ok, checked.ok ? "" : checked.problems.join("; ")).toBe(true)
    const rows = snapshot.data.rows as readonly Record<string, unknown>[]
    expect(rows.map((row) => row.id)).toEqual(["CPU/standard", "T4/standard"])
    expect(rows[1]).toMatchObject({ kind: "spec", eligible: true, allowed: true, verdict: "eligible" })
  })
})

describe("colab.usage", () => {
  test("is a record of runtime-hours, running runtimes, estimate and automation", async () => {
    const options = { access: "all", accounts: { work: { access: "write" } } }
    const { deps, fakes } = fakeDeps({ options })
    fakes.clock.current = new Date("2026-11-21T09:00:00.000Z")
    fakes.auth.grants.set("work", ["https://www.googleapis.com/auth/colaboratory"])
    const snapshot = await readUsage(deps, consumerAccount, sourceCall("work"))
    expect(snapshot.trust).toBe("untrusted")
    expect(snapshot.asOf).toBe("2026-11-21T09:00:00.000Z")
    const checked = checkOutput("record", snapshot.data)
    expect(checked.ok, checked.ok ? "" : checked.problems.join("; ")).toBe(true)
    expect(snapshot.data.title).toBe("Colab usage")
    expect(snapshot.data.fields.map((field) => field.label)).toEqual(["Accounts", "Runtimes", "Runtimes running", "Runtime-hours today", "Enterprise estimate today", "Automation"])
  })
})
