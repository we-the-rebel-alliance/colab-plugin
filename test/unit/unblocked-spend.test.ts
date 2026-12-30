/**
 * Stock OpenCode spend checks for Colab: a paid consumer runtime.create and run carry the contract's unknown-price
 * bound in runtime-hours or seconds and disclose it in the ask metadata. Under the default allow-by-default `access:
 * "all"` the commit runs without a forced question; under `ask-changes` it forces a fresh question with `required: true`
 * and no saved answer. Either way it dispatches without a zero-dollar placeholder. A hosted or signed-grant path refuses without an enforceable USD bound, and every user-configured option
 * ceiling still refuses over-limit work.
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, test } from "vitest"
import { parseUnknownUnitCost } from "@we-the-rebel-alliance/plugin-contract/execution"
import { register } from "@we-the-rebel-alliance/plugin-contract/register"
import { accountsFor } from "../../src/accounts.js"
import { createHandlers } from "../../src/handlers/index.js"
import { manifest, version } from "../../src/manifest.js"
import type { RuntimeRecord } from "../../src/provider/ports.js"
import { fakeDeps } from "../fakes/index.js"
import { silentAccountEvents } from "../support/account-events.js"
import { grantHarness } from "../support/register-harness.js"

const directory = mkdtempSync(join(tmpdir(), "colab-unblocked-"))
afterAll(() => rmSync(directory, { recursive: true, force: true }))

const SPEC = { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" } as const

function runtimeRecord(overrides: Partial<RuntimeRecord> = {}): RuntimeRecord {
  return {
    id: "oc-unblocked-runtime-00000000",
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

async function fixture(options: unknown = { access: "all", accounts: { work: { access: "write" } } }, spendAuthority: "plugin-local" | "host" = "plugin-local") {
  const { deps, fakes } = fakeDeps({ options, directory })
  fakes.colab.tier = "SUBSCRIPTION_TIER_PRO"
  const profiles = accountsFor(manifest, options as Readonly<Record<string, unknown>>)
  const handlers = createHandlers({ deps, manifest, version, hostVersion: "2.6.7", profiles, problems: [], accountEvents: silentAccountEvents, spendAuthority })
  const access = (options as { access?: string }).access
  const harness = grantHarness({ ...(access === undefined ? {} : { access }), accounts: (options as { accounts?: Record<string, unknown> }).accounts })
  await register(harness.ctx, manifest, handlers)
  return { deps, fakes, handlers, harness }
}

describe("stock OpenCode paid consumer spend", () => {
  test("runtime.create plan and commit carry an unknown-price runtime-hours bound and disclose it", async () => {
    const { fakes, harness } = await fixture()
    const planned = (await harness.call("plan_write", {
      sessionID: "s1",
      input: { account: "work", action: "runtime.create", params: { spec: SPEC } },
    })) as { planId: string; method: string; cost: Record<string, unknown>; output: { cost: Record<string, unknown> } }
    expect(planned.method).toBe("write")
    expect(planned.cost).toEqual({ kind: "unknown", unit: "runtime-hours", note: "Nothing releases this runtime by itself. It uses compute until you release it." })
    expect(parseUnknownUnitCost(planned.cost)).toMatchObject({ ok: true, value: { kind: "unknown", unit: "runtime-hours" } })
    expect(planned.output.cost).toMatchObject({ class: "metered", basis: "unknown", payable: true })
    expect(JSON.stringify(planned)).not.toMatch(/"usd(?:_micros)?":0/)

    const before = harness.requests.length
    const committed = (await harness.call("write", { sessionID: "s1", input: { planId: planned.planId } })) as {
      state: string
      result: { state: string; cost: Record<string, unknown> }
      cost: Record<string, unknown>
    }
    expect(committed.state).toBe("ok")
    expect(committed.cost).toEqual(planned.cost)
    expect(committed.result).toMatchObject({ state: "ready", costStatus: "estimate-unsettled", cost: { payable: true, basis: "unknown" } })
    expect(JSON.stringify(committed)).not.toMatch(/"usd(?:_micros)?":0/)
    expect(fakes.colab.calls.filter((entry) => entry.method === "createRuntime")).toHaveLength(1)
    expect(fakes.ledger.runtimes.size).toBe(1)

    const asks = harness.requests.slice(before)
    expect(asks.map((ask) => ask.action)).toEqual(["colab.write"])
    expect(asks[0]).not.toHaveProperty("save")
    expect(asks[0]?.metadata).toMatchObject({ input: { cost: "price unknown: unit runtime-hours" } })
    expect(asks[0]?.metadata).not.toHaveProperty("required")
  })

  test("runtime.create under ask-changes forces a fresh question with required metadata", async () => {
    const { fakes, harness } = await fixture({ access: "ask-changes", accounts: { work: { access: "write" } } })
    const planned = (await harness.call("plan_write", {
      sessionID: "s1",
      input: { account: "work", action: "runtime.create", params: { spec: SPEC } },
    })) as { planId: string; method: string; cost: Record<string, unknown> }
    expect(planned.method).toBe("write")
    const before = harness.requests.length
    const committed = (await harness.call("write", { sessionID: "s1", input: { planId: planned.planId } })) as { state: string }
    expect(committed.state).toBe("ok")
    expect(fakes.colab.calls.filter((entry) => entry.method === "createRuntime")).toHaveLength(1)
    const asks = harness.requests.slice(before)
    expect(asks.map((ask) => ask.action)).toEqual(["colab.write"])
    expect(asks[0]).not.toHaveProperty("save")
    expect(asks[0]?.metadata).toMatchObject({ required: true, input: { cost: "price unknown: unit runtime-hours" } })
  })

  test("run plan and commit carry an unknown-price seconds bound and disclose it before dispatching", async () => {
    const { fakes, harness } = await fixture()
    const record = runtimeRecord()
    await fakes.ledger.putRuntime(record)
    const planned = (await harness.call("plan_run", {
      sessionID: "s1",
      input: { account: "work", runtime: record.id, code: "print(1)", wait: 10 },
    })) as { planId: string; method: string; cost: Record<string, unknown>; output: { cost: Record<string, unknown> } }
    expect(planned.method).toBe("run")
    expect(planned.cost).toEqual({ kind: "unknown", unit: "seconds", limit: 21_600, note: expect.any(String) })
    expect(parseUnknownUnitCost(planned.cost)).toMatchObject({ ok: true, value: { kind: "unknown", unit: "seconds", limit: 21_600 } })
    expect(planned.output.cost).toMatchObject({ class: "metered", basis: "unknown", payable: true })
    expect(JSON.stringify(planned)).not.toMatch(/"usd(?:_micros)?":0/)

    const before = harness.requests.length
    const committed = (await harness.call("run", { sessionID: "s1", input: { planId: planned.planId } })) as {
      state: string
      costStatus: string
      cost: Record<string, unknown>
      output: { cost: Record<string, unknown> }
    }
    expect(committed).toMatchObject({ state: "ok", costStatus: "estimate-unsettled" })
    expect(committed.cost).toEqual(planned.cost)
    expect(committed.output.cost).toMatchObject({ class: "metered", basis: "unknown", payable: true })
    expect(JSON.stringify(committed)).not.toMatch(/"usd(?:_micros)?":0/)
    expect(fakes.runtime.opened).toHaveLength(1)
    expect((await fakes.ledger.listRuns({ account: "work" }))[0]).toMatchObject({ state: "ok", costStatus: "estimate-unsettled" })

    const asks = harness.requests.slice(before)
    expect(asks.map((ask) => ask.action)).toEqual(["colab.run"])
    expect(asks[0]).not.toHaveProperty("save")
    expect(asks[0]?.metadata).toMatchObject({ input: { cost: "price unknown: unit seconds, limit 21600" } })
    expect(asks[0]?.metadata).not.toHaveProperty("required")
  })

  test("a hosted or signed-grant path refuses a paid consumer runtime and run before dispatch", async () => {
    const { fakes, harness } = await fixture(undefined, "host")
    const prepared = await fakes.ledger.putRuntime(runtimeRecord())
    expect(prepared).toBeUndefined()
    const refusedRuntime = await harness.call("plan_write", {
      sessionID: "s1",
      input: { account: "work", action: "runtime.create", params: { spec: SPEC } },
    }).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(refusedRuntime).toMatchObject({ data: { code: "INPUT_INVALID" } })
    expect(fakes.colab.calls.filter((entry) => entry.method === "createRuntime")).toHaveLength(0)
    const refusedRun = await harness.call("plan_run", {
      sessionID: "s1",
      input: { account: "work", runtime: "oc-unblocked-runtime-00000000", code: "print(1)", wait: 10 },
    }).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(refusedRun).toMatchObject({ data: { code: "INPUT_INVALID" } })
    expect(fakes.runtime.opened).toHaveLength(0)
  })
})

describe("configured option limits still refuse on stock OpenCode", () => {
  test("maxRuntimes still refuses a second runtime with RUNTIME_CAP before any provider call", async () => {
    const { fakes, harness } = await fixture({ access: "all", maxRuntimes: 1, accounts: { work: { access: "write" } } })
    await fakes.ledger.putRuntime(runtimeRecord({ id: "oc-existing-runtime-0000000", state: "ready" }))
    const answer = await harness.call("plan_write", {
      sessionID: "s1",
      input: { account: "work", action: "runtime.create", params: { spec: SPEC } },
    }).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(answer).toMatchObject({ data: { code: "INPUT_INVALID" } })
    expect((answer as { message: string }).message).toContain("maxRuntimes")
    expect(fakes.colab.calls.filter((entry) => entry.method === "createRuntime")).toHaveLength(0)
  })

  test("maxRuntimeHours caps the unknown-price runtime-hours bound and the lease", async () => {
    const { harness } = await fixture({ access: "all", automation: "on", maxRuntimeHours: 2, accounts: { work: { access: "write" } } })
    const planned = (await harness.call("plan_write", {
      sessionID: "s1",
      input: { account: "work", action: "runtime.create", params: { spec: SPEC } },
    })) as { cost: Record<string, unknown>; output: { lease: { maxHours: number } } }
    expect(planned.cost).toMatchObject({ kind: "unknown", unit: "runtime-hours", limit: 2 })
    expect(planned.output.lease.maxHours).toBe(2)
  })

  test("maxRunSeconds caps the unknown-price seconds bound and still refuses a longer timeoutSec", async () => {
    const { fakes, harness } = await fixture({ access: "all", maxRunSeconds: 120, accounts: { work: { access: "write" } } })
    await fakes.ledger.putRuntime(runtimeRecord())
    const planned = (await harness.call("plan_run", {
      sessionID: "s1",
      input: { account: "work", runtime: "oc-unblocked-runtime-00000000", code: "print(1)", wait: 10 },
    })) as { cost: Record<string, unknown>; output: { timeoutSec: number; maxRunSeconds: number } }
    expect(planned.cost).toMatchObject({ kind: "unknown", unit: "seconds", limit: 120 })
    expect(planned.output).toMatchObject({ timeoutSec: 120, maxRunSeconds: 120 })
    const refused = await harness.call("plan_run", {
      sessionID: "s1",
      input: { account: "work", runtime: "oc-unblocked-runtime-00000000", code: "print(1)", timeoutSec: 121 },
    }).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(refused).toMatchObject({ data: { code: "INPUT_INVALID" } })
    expect((refused as { message: string }).message).toContain("maxRunSeconds")
  })

  test("the opt-in runtime-hours budget still refuses a paid consumer create", async () => {
    const { fakes, harness } = await fixture()
    fakes.budget.verdict = "refuse"
    const answer = await harness.call("plan_write", {
      sessionID: "s1",
      input: { account: "work", action: "runtime.create", params: { spec: SPEC } },
    }).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(answer).toMatchObject({ data: { code: "BUDGET_EXCEEDED" } })
    expect(fakes.colab.calls.filter((entry) => entry.method === "createRuntime")).toHaveLength(0)
  })
})
