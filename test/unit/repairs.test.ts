/**
 * Run, job and schedule previews show code with generous line limits, hidden-line counts and all-line risk flags;
 * runtime.create omits automatic-release promises when automation is off; and schedule previews count all runs and
 * carry either the exact total or an explicit unknown-cost disclosure into the confirmation question.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { register } from "@we-the-rebel-alliance/plugin-contract/register"
import { accountsFor } from "../../src/accounts.js"
import { createHandlers } from "../../src/handlers/index.js"
import { manifest, version } from "../../src/manifest.js"
import { NO_AUTO_RELEASE_NOTE, previewCostBound } from "../../src/provider/cost/metering.js"
import { countOccurrencesBetween, parseCron } from "../../src/provider/enterprise/cron.js"
import { PREVIEW_LINE_LIMIT, flagged } from "../../src/provider/execution/run.js"
import type { RuntimeRecord } from "../../src/provider/ports.js"
import { fakeDeps } from "../fakes/index.js"
import { silentAccountEvents } from "../support/account-events.js"
import { grantHarness } from "../support/register-harness.js"

const SPEC = { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" } as const
const ENTERPRISE_OPTIONS = {
  access: "all",
  accounts: {
    work: { backend: "enterprise", mode: "token", access: "write", tokenEnv: "COLAB_TOKEN", project: "proj", region: "us-central1", outputBucket: "gs://my-bucket/out", serviceAccount: "runner@proj.iam.gserviceaccount.com" },
  },
}

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "colab-repairs-"))
  dirs.push(dir)
  return dir
}

function runtimeRecord(overrides: Partial<RuntimeRecord> = {}): RuntimeRecord {
  return {
    id: "oc-repairs-runtime-00000000",
    account: "work",
    backend: "colab",
    spec: SPEC,
    createdAt: "2026-11-21T08:00:00.000Z",
    nonce: "0123456789abcdef0123456789abcdef",
    keep: ["/content/outputs/**"],
    lease: { releaseAfterIdleMinutes: 20, maxHours: 4 },
    state: "ready",
    tier: "SUBSCRIPTION_TIER_PRO",
    calibration: {
      hiddenPathsVisible: false,
      baselineConnections: {},
      probeKernel: { id: "kernel-probe", executionCount: 1, startMs: 1, rttMs: 1 },
      snippetVersion: "test",
      at: "2026-11-21T08:00:10.000Z",
    },
    ...overrides,
  }
}

async function setup(options: Record<string, unknown> = { access: "all", accounts: { work: { access: "write" } } }) {
  const directory = tempDir()
  const { deps, fakes } = fakeDeps({ options, directory })
  fakes.colab.tier = "SUBSCRIPTION_TIER_PRO"
  const profiles = accountsFor(manifest, options)
  const handlers = createHandlers({ deps, manifest, version, hostVersion: "2.6.7", profiles, problems: [], accountEvents: silentAccountEvents, spendAuthority: "plugin-local" })
  const harness = grantHarness({ access: "all", accounts: options.accounts as Record<string, unknown> | undefined })
  await register(harness.ctx, manifest, handlers)
  return { directory, deps, fakes, harness }
}

function writeNotebook(directory: string, name: string, codeLines: string[]): string {
  const path = join(directory, name)
  writeFileSync(
    path,
    JSON.stringify({
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {},
      cells: [{ id: "c1", cell_type: "code", metadata: {}, execution_count: null, outputs: [], source: codeLines.map((line, i) => (i === codeLines.length - 1 ? line : `${line}\n`)) }],
    }),
  )
  return name
}

describe("code previews and all-line flags", () => {
  it("shows all 9 lines of direct code, flags delete and shell lines, and puts them in the question", async () => {
    const { fakes, harness } = await setup()
    const record = runtimeRecord()
    await fakes.ledger.putRuntime(record)
    const code = [
      "a = 1",
      "b = 2",
      "c = 3",
      "d = 4",
      "e = 5",
      "f = 6",
      "import shutil",
      "shutil.rmtree('/content/drive/MyDrive')",
      "import os; os.system('rm -rf /tmp/x')",
    ].join("\n")

    const planned = (await harness.call("plan_run", { sessionID: "s1", input: { account: "work", runtime: record.id, code, wait: 10 } })) as {
      planId: string
      changes: string[]
      output: { cells: { lines: string[]; flags?: { line: number; flag: string }[] }[] }
    }
    expect(planned.output.cells[0]!.lines).toHaveLength(9)
    expect(planned.output.cells[0]!.flags?.map((entry) => entry.flag)).toEqual(expect.arrayContaining(["delete", "shell"]))
    expect(planned.changes.join("\n")).toContain("shutil.rmtree")
    expect(planned.changes.join("\n")).toContain("delete")

    const before = harness.requests.length
    await harness.call("run", { sessionID: "s1", input: { planId: planned.planId } })
    const askText = JSON.stringify(harness.requests.slice(before)[0]?.metadata)
    expect(askText).toContain("delete")
    expect(askText).toContain("shell")
    expect(askText).toContain("shutil.rmtree")
  })

  it("reports hidden line counts above PREVIEW_LINE_LIMIT while scanning hidden lines for flags", async () => {
    const { fakes, harness } = await setup()
    const record = runtimeRecord()
    await fakes.ledger.putRuntime(record)
    const lines = Array.from({ length: PREVIEW_LINE_LIMIT + 10 }, (_, index) =>
      index === PREVIEW_LINE_LIMIT + 5 ? "os.system('rm -rf /content/drive/MyDrive/data')" : `x_${index} = ${index}`,
    )
    expect(flagged(lines[PREVIEW_LINE_LIMIT + 5]!)).toEqual(expect.arrayContaining(["shell", "delete"]))

    const planned = (await harness.call("plan_run", { sessionID: "s1", input: { account: "work", runtime: record.id, code: lines.join("\n"), wait: 10 } })) as {
      changes: string[]
      output: { cells: { lines: string[]; moreLines?: number }[]; moreLines?: number; moreLinesNote?: string; flaggedLines?: { line: number; flags: string[] }[] }
    }
    expect(planned.output.cells[0]!.lines).toHaveLength(PREVIEW_LINE_LIMIT)
    expect(planned.output.cells[0]!.moreLines).toBe(10)
    expect(planned.output.moreLines).toBe(10)
    expect(planned.output.moreLinesNote).toContain("10 more lines not shown")
    expect(planned.changes[0]).toContain("10 more lines not shown")
    expect(planned.changes[0]).toContain("delete")
    expect(planned.output.flaggedLines?.some((entry) => entry.line === PREVIEW_LINE_LIMIT + 6 && entry.flags.includes("delete"))).toBe(true)
  })

  it("shows notebook code and all-line flags for Enterprise job.create and schedule.create previews", async () => {
    const { directory, harness } = await setup(ENTERPRISE_OPTIONS)
    const lines = Array.from({ length: PREVIEW_LINE_LIMIT + 5 }, (_, index) =>
      index === PREVIEW_LINE_LIMIT + 2 ? "shutil.rmtree('/content/drive/MyDrive/archive')" : `print(${index})`,
    )
    const notebook = writeNotebook(directory, "nb.ipynb", lines)

    const jobPlan = (await harness.call("plan_write", {
      sessionID: "s1",
      input: { account: "work", action: "job.create", params: { notebook: { path: notebook }, displayName: "cleanup-job" } },
    })) as {
      changes: string[]
      output: { notebook: { codeCells: { lines: string[] }[]; moreLines?: number; flaggedLines?: { line: number; flags: string[] }[] } }
    }
    expect(jobPlan.output.notebook.codeCells[0]!.lines).toHaveLength(PREVIEW_LINE_LIMIT)
    expect(jobPlan.output.notebook.moreLines).toBe(5)
    expect(jobPlan.output.notebook.flaggedLines?.some((entry) => entry.flags.includes("delete"))).toBe(true)
    expect(jobPlan.changes[0]).toContain("5 more lines not shown")
    expect(jobPlan.changes[0]).toContain("delete")
    expect(jobPlan.changes.join("\n")).toContain("shutil.rmtree")

    const endTime = new Date(Date.now() + 7 * 86_400_000).toISOString()
    const schedPlan = (await harness.call("plan_write", {
      sessionID: "s1",
      input: { account: "work", action: "schedule.create", params: { notebook: { path: notebook }, displayName: "cleanup-sched", cron: "0 9 * * *", endTime } },
    })) as {
      changes: string[]
      output: { notebook: { codeCells: { lines: string[] }[]; moreLines?: number; flaggedLines?: { line: number; flags: string[] }[] } }
    }
    expect(schedPlan.output.notebook.codeCells[0]!.lines).toHaveLength(PREVIEW_LINE_LIMIT)
    expect(schedPlan.output.notebook.moreLines).toBe(5)
    expect(schedPlan.changes[0]).toContain("5 more lines not shown")
    expect(schedPlan.changes[0]).toContain("delete")
  })
})

describe("auto-release disclosure", () => {
  it("omits lease and limit and warns plainly when automation is off", async () => {
    const off = await setup()
    const plannedOff = (await off.harness.call("plan_write", {
      sessionID: "s1",
      input: { account: "work", action: "runtime.create", params: { spec: SPEC } },
    })) as {
      planId: string
      changes: string[]
      cost: Record<string, unknown>
      output: Record<string, unknown>
    }
    expect(plannedOff.output).not.toHaveProperty("lease")
    expect(plannedOff.output.autoRelease).toBe(false)
    expect(plannedOff.output.autoReleaseNote).toBe(NO_AUTO_RELEASE_NOTE)
    expect(plannedOff.cost).not.toHaveProperty("limit")
    expect(plannedOff.cost.note).toBe(NO_AUTO_RELEASE_NOTE)
    expect(plannedOff.changes[0]).toContain(NO_AUTO_RELEASE_NOTE)

    const before = off.harness.requests.length
    await off.harness.call("write", { sessionID: "s1", input: { planId: plannedOff.planId } })
    expect(JSON.stringify(off.harness.requests.slice(before)[0]?.metadata)).toContain(NO_AUTO_RELEASE_NOTE)

    const on = await setup({ access: "all", automation: "on", accounts: { work: { access: "write" } } })
    const plannedOn = (await on.harness.call("plan_write", {
      sessionID: "s1",
      input: { account: "work", action: "runtime.create", params: { spec: SPEC } },
    })) as { cost: Record<string, unknown>; output: Record<string, unknown> }
    expect(plannedOn.output.lease).toEqual({ releaseAfterIdleMinutes: 20, maxHours: 4 })
    expect(plannedOn.cost.limit).toBe(4)
  })
})

describe("schedule run counts and cost bounds", () => {
  it("counts all runs past 1000 and puts totalUsdMicros into the confirmation question", async () => {
    const start = new Date("2026-11-21T00:00:00.000Z")
    const end = new Date(start.getTime() + 360 * 86_400_000)
    expect(countOccurrencesBetween(parseCron("*/15 * * * *"), start, end)).toBe(34_560)

    const { directory, deps, harness } = await setup(ENTERPRISE_OPTIONS)
    const now = deps.clock.now()
    const endTime = new Date(now.getTime() + 360 * 86_400_000).toISOString()
    const notebook = writeNotebook(directory, "sched.ipynb", ["print('ok')"])
    const planned = (await harness.call("plan_write", {
      sessionID: "s1",
      input: { account: "work", action: "schedule.create", params: { notebook: { path: notebook }, displayName: "frequent", cron: "*/15 * * * *", timeoutMinutes: 5, endTime } },
    })) as {
      planId: string
      changes: string[]
      cost: { kind: string; usd_micros: number }
      output: { cost: { totalRuns: number; runsPerMonth: number; totalUsdMicros: number; totals: { totalUsdMicros: number } } }
    }
    expect(planned.output.cost.totalRuns).toBeGreaterThan(30_000)
    expect(planned.output.cost.runsPerMonth).toBeGreaterThan(2_500)
    expect(planned.cost).toEqual({ kind: "bound", usd_micros: planned.output.cost.totals.totalUsdMicros })
    expect(planned.cost.usd_micros).toBeGreaterThan(500_000_000)
    expect(planned.changes[0]).toContain(`${planned.output.cost.totalRuns} runs`)

    const before = harness.requests.length
    await harness.call("write", { sessionID: "s1", input: { planId: planned.planId } })
    const askText = JSON.stringify(harness.requests.slice(before)[0]?.metadata)
    expect(askText).toContain(String(planned.cost.usd_micros))
  })

  it("reports an unknown total instead of falling back to the 1-run cap when endTime cannot be counted", async () => {
    const { directory, deps, harness } = await setup(ENTERPRISE_OPTIONS)
    const endTime = new Date(deps.clock.now().getTime() + 5 * 365 * 86_400_000).toISOString()
    const notebook = writeNotebook(directory, "long.ipynb", ["print('long')"])
    const planned = (await harness.call("plan_write", {
      sessionID: "s1",
      input: { account: "work", action: "schedule.create", params: { notebook: { path: notebook }, displayName: "long", cron: "0 9 * * *", timeoutMinutes: 5, endTime } },
    })) as {
      changes: string[]
      cost: { kind: string; unit?: string }
      output: { cost: { totalUnknown?: boolean } }
    }
    expect(planned.output.cost.totalUnknown).toBe(true)
    expect(planned.cost.kind).toBe("unknown")
    expect(planned.cost).not.toHaveProperty("usd_micros")
    expect(planned.changes[0]).toContain("total cost unknown")
  })

  it("uses the monthly estimate for schedule.update and schedule.resume bounds", () => {
    expect(
      previewCostBound({
        kind: "schedule.update",
        cap: { usdMicros: 5_000_000 },
        totals: { perRunUsdMicros: 1_000_000, perMonthUsdMicros: 30_000_000, runsPerMonth: 30 },
      }),
    ).toEqual({ kind: "bound", usd_micros: 30_000_000 })
    expect(
      previewCostBound({
        kind: "schedule.resume",
        cap: { usdMicros: 5_000_000 },
        totals: { perRunUsdMicros: 1_000_000, perMonthUsdMicros: 12_000_000, runsPerMonth: 12 },
      }),
    ).toEqual({ kind: "bound", usd_micros: 12_000_000 })
  })
})
