/**
 * The programmatic Colab synthetic fixture and its HTTP and MCP adapters.
 *
 * These tests validate the fixture through the public conformance surface, compare the returned fixture and its
 * frozen reference identity fields and callbacks, drive the real Google API clients over the fixture fetch adapter,
 * compare exact effects and complete state transitions with the independently declared expectations, and prove wrong
 * identity, foreign project, server, argument, payload, effect and state answers are rejected. Every adapter call is
 * counted at its entry, separately from applied effects. The pinned v0.8.3 conformance worker is deliberately not
 * run; no real API, credential, sign-in or cloud runtime is touched.
 */
import {
  isTrustedSyntheticFixture,
  syntheticProviderFixture,
  type SyntheticEffectInput,
  type SyntheticFetchRequest,
  type SyntheticFetchResponse,
  type SyntheticProviderContext,
  type SyntheticProviderFixture,
  type SyntheticProviderFixtureSpec,
} from "@we-the-rebel-alliance/plugin-contract/conformance"
import { describe, expect, test } from "vitest"
import { manifest } from "../../src/manifest.js"
import { createColabApi } from "../../src/provider/runtime/api.js"
import { createVertex } from "../../src/provider/enterprise/vertex.js"
import { FakeClock, MemoryLedger } from "../fakes/index.js"
import { loadOptions } from "../../src/options.js"
import { loadKitFactoryGraphs } from "../support/kit-factory-graphs.js"
import { effectProblems, sameJson } from "../support/synthetic-effects.js"
import {
  COLAB_FIXTURE_ACCOUNTS,
  COLAB_FIXTURE_CLEANUP_RUNTIME,
  COLAB_FIXTURE_CREDENTIALS,
  COLAB_FIXTURE_CPU,
  COLAB_FIXTURE_ENTERPRISE_RUNTIME,
  COLAB_FIXTURE_ENTERPRISE_TEMPLATE,
  COLAB_FIXTURE_EXPECTED_EFFECTS,
  COLAB_FIXTURE_INPUTS,
  COLAB_FIXTURE_JOB_DELETE,
  COLAB_FIXTURE_RAW_OPTIONS,
  COLAB_FIXTURE_SCHEDULE_PAUSE,
  COLAB_FIXTURE_SCHEDULE_RESUME,
  COLAB_MCP_TOOLS,
  callColabFetch,
  callColabMcp,
  colabAnswerAsk,
  colabSyntheticFixture,
  createColabFixtureState,
  createFixture,
} from "./synthetic-fixture.js"
import {
  callColabFetch as referenceFetch,
  callColabMcp as referenceMcpCall,
  colabAnswerAsk as referenceAnswerAsk,
  colabFixtureReference,
} from "./colab-fixture-reference.js"

const contextFor = (state: Record<string, unknown>, account: string, effects: SyntheticEffectInput[]): SyntheticProviderContext => ({
  state,
  account,
  credentials: { ...COLAB_FIXTURE_CREDENTIALS },
  recordEffect(input) {
    effects.push(input)
  },
})

const request = (url: string, method: string, account: string, body?: unknown, headers: Record<string, string> = {}): SyntheticFetchRequest => {
  const text = body === undefined ? "" : JSON.stringify(body)
  return {
    url,
    method,
    headers: { authorization: `Bearer ${COLAB_FIXTURE_CREDENTIALS[account]}`, accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    body: text,
    json: body,
    account,
  }
}

const realFetchFor = (account: string, state: Record<string, unknown>, effects: SyntheticEffectInput[], attempts: SyntheticFetchRequest[]): typeof fetch =>
  (async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init)
    const body = req.method === "GET" || req.method === "DELETE" ? "" : await req.clone().text()
    let json: unknown
    if (body.trim() !== "") json = JSON.parse(body)
    const syntheticRequest: SyntheticFetchRequest = {
      url: req.url,
      method: req.method,
      headers: Object.fromEntries(req.headers.entries()),
      body,
      json,
      account,
    }
    attempts.push(syntheticRequest)
    const answer: SyntheticFetchResponse = await callColabFetch(syntheticRequest, contextFor(state, account, effects))
    const responseBody = answer.body === undefined || answer.body === null ? null : typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body)
    return new Response(responseBody, { status: answer.status ?? 200, headers: answer.headers })
  }) as typeof fetch

const operations = async (input: { readonly account: string; readonly state?: Record<string, unknown> }) => {
  const state = input.state ?? createColabFixtureState()
  const effects: SyntheticEffectInput[] = []
  const attempts: SyntheticFetchRequest[] = []
  const rawOptions = { access: "all", accounts: Object.fromEntries(COLAB_FIXTURE_ACCOUNTS.map((account) => [account.alias, account.profile ?? {}])) }
  const grants = new Map<string, readonly string[]>()
  const emails = new Map<string, string>()
  for (const account of COLAB_FIXTURE_ACCOUNTS) {
    const enterprise = account.profile?.["backend"] === "enterprise"
    grants.set(account.alias, enterprise ? ["https://www.googleapis.com/auth/cloud-platform"] : ["https://www.googleapis.com/auth/colaboratory", "https://www.googleapis.com/auth/drive.file"])
    emails.set(account.alias, `${account.alias}@example.test`)
  }
  const auth = {
    async token(account: string, _scopes: readonly string[], _signal: AbortSignal) {
      const credential = COLAB_FIXTURE_CREDENTIALS[account]
      if (credential === undefined) throw new Error(`no synthetic credential for ${account}`)
      return credential
    },
    async identity(account: string) {
      const email = emails.get(account)
      return email === undefined ? undefined : { email, verified: true }
    },
    async scopes(account: string) {
      return grants.get(account) ?? []
    },
  }
  const clock = new FakeClock(new Date("2026-12-01T09:00:00.000Z"))
  const env = {
    options: loadOptions(rawOptions),
    directory: "/tmp/colab-fixture-adapter",
    clock,
    auth,
    ledger: new MemoryLedger(clock),
    fetch: realFetchFor(input.account, state, effects, attempts),
  }
  return { state, effects, attempts, env }
}

const freezeLocal = <T>(value: T): T => {
  if (typeof value === "object" && value !== null) {
    for (const child of Object.values(value as Record<string, unknown>)) freezeLocal(child)
    Object.freeze(value)
  }
  return value
}

/** Freeze an independent clone of the complete reference before invoking any factory. */
function independentlyFrozenReference(source: ReturnType<typeof colabFixtureReference>) {
  const freeze = <T>(value: T): T => freezeLocal(structuredClone(value))
  return freezeLocal({
    plugin: source.plugin,
    accounts: freeze(source.accounts),
    state: freeze(source.state),
    inputs: freeze(source.inputs),
    expectedEffects: freeze(source.expectedEffects),
    fetch: source.fetch,
    answerAsk: source.answerAsk,
    mcp: { tools: freeze(source.mcp?.tools ?? []), call: source.mcp?.call },
  })
}

function deepFrozen(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return true
  if (!Object.isFrozen(value)) return false
  return Object.values(value as Record<string, unknown>).every((child) => deepFrozen(child))
}

function exactImmutable(value: unknown, allowFunctions = false, active = new Set<object>()): boolean {
  if (value === null) return true
  if (typeof value === "string" || typeof value === "boolean") return true
  if (typeof value === "number") return Number.isFinite(value)
  if (typeof value === "function") return allowFunctions
  if (typeof value !== "object" || !Object.isFrozen(value) || active.has(value)) return false
  const array = Array.isArray(value)
  const prototype = Object.getPrototypeOf(value)
  if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) return false
  const keys = Reflect.ownKeys(value)
  if (array && keys.length !== (value as readonly unknown[]).length + 1) return false
  active.add(value)
  const valid = keys.every((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (descriptor === undefined || descriptor.configurable || !("value" in descriptor) || descriptor.writable) return false
    if (array && key === "length") return descriptor.enumerable === false
    if (array && (typeof key !== "string" || !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= (value as readonly unknown[]).length)) return false
    if (typeof key !== "string" || !descriptor.enumerable) return false
    return exactImmutable(descriptor.value, allowFunctions, active)
  })
  active.delete(value)
  return valid
}

const rawSchedule = (entry: Readonly<Record<string, unknown>>): Record<string, unknown> => {
  const { jobRequest, ...rest } = entry
  return { ...rest, ...(jobRequest === undefined ? {} : { createNotebookExecutionJobRequest: jobRequest }) }
}

describe("the programmatic Colab syntheticProviderFixture", () => {
  test("is trusted, complete for all nine action pairs and eight read-only MCP tools, and independently specified", async () => {
    expect(isTrustedSyntheticFixture(colabSyntheticFixture)).toBe(true)
    expect(isTrustedSyntheticFixture({ ...colabSyntheticFixture })).toBe(false)
    expect(isTrustedSyntheticFixture({ ...colabSyntheticFixture, kind: "synthetic-provider-fixture" })).toBe(false)
    expect(exactImmutable(colabSyntheticFixture)).toBe(true)
    expect(colabSyntheticFixture.plugin).toBe("colab")
    expect(colabSyntheticFixture.accounts.map((account) => account.alias)).toEqual(["work", "personal", "ent"])
    for (const account of colabSyntheticFixture.accounts) expect(account.credential).toMatch(/^synthetic-/)
    expect(COLAB_FIXTURE_ACCOUNTS).toHaveLength(3)
    expect(COLAB_FIXTURE_RAW_OPTIONS()).toEqual({
      access: "all",
      accounts: { work: { access: "write" }, personal: { access: "write" }, ent: { backend: "enterprise", access: "write", project: "fixture-proj", region: "us-central1", outputBucket: "gs://fixture-bucket", serviceAccount: "fixture-runner@fixture-proj.iam.gserviceaccount.com" } },
    })
    expect(loadOptions(COLAB_FIXTURE_RAW_OPTIONS()).accounts.map((account) => account.alias)).toEqual(["work", "personal", "ent"])

    const actionCommitMethods = manifest.actions.map((action) => action.commit).sort()
    expect(actionCommitMethods).toEqual(["cancel", "cleanup", "delete", "download", "edit", "pause", "run", "upload", "write"])
    expect(Object.keys(COLAB_FIXTURE_EXPECTED_EFFECTS).sort()).toEqual(actionCommitMethods)
    for (const action of manifest.actions) {
      expect(COLAB_FIXTURE_INPUTS[action.preview], action.id).toBeDefined()
      expect(colabSyntheticFixture.inputs[action.preview], action.id).toBeDefined()
      const expected = colabSyntheticFixture.expectedEffects[action.commit]
      expect(expected, action.commit).toBeDefined()
      expect(expected?.account).toMatch(/^(work|personal|ent)$/)
      expect(expected?.operation).not.toBe("")
      expect(expected?.target).not.toBe("")
      expect(sameJson(expected?.state.before, expected?.state.after)).toBe(false)
      expect(expected?.state.path).toContain(expected?.target)
    }
    const mcpMethods = Object.keys(manifest.methods).filter((method) => method.startsWith("mcp:"))
    expect(mcpMethods).toHaveLength(8)
    for (const method of mcpMethods) expect(manifest.methods[method]?.class).toBe("read")
    expect(COLAB_MCP_TOOLS.map((tool) => tool.name).sort()).toEqual(mcpMethods.map((method) => method.slice("mcp:".length)).sort())
    expect(COLAB_MCP_TOOLS.every((tool) => tool.mutating === false)).toBe(true)
    expect(Object.keys(colabSyntheticFixture.expectedEffects).some((key) => key.startsWith("mcp:"))).toBe(false)
    expect(Object.keys(colabSyntheticFixture.inputs).sort()).toEqual(
      ["plan_write", "plan_delete", "plan_edit", "plan_run", "plan_cancel", "plan_upload", "plan_download", "plan_pause", "plan_cleanup", "events_list", "probe", "accounts_add", "accounts_remove"].sort(),
    )
    expect(colabSyntheticFixture.inputs.accounts_add).toEqual({ alias: "fixturetemp", profile: { access: "write" } })
    expect(colabSyntheticFixture.inputs.accounts_remove).toEqual({ alias: "fixturetemp" })

    const moduleReference = colabFixtureReference()
    expect(deepFrozen(moduleReference)).toBe(true)
    expect(exactImmutable(moduleReference, true)).toBe(true)
    const reference = independentlyFrozenReference(moduleReference)
    expect(deepFrozen(reference)).toBe(true)
    expect(exactImmutable(reference, true)).toBe(true)
    expect(Object.keys(reference).sort()).toEqual(["accounts", "answerAsk", "expectedEffects", "fetch", "inputs", "mcp", "plugin", "state"])
    expect(Object.keys(reference.mcp).sort()).toEqual(["call", "tools"])
    expect(reference.fetch).toBe(referenceFetch)
    expect(reference.answerAsk).toBe(referenceAnswerAsk)
    expect(reference.mcp.call).toBe(referenceMcpCall)
    expect(reference.state).toEqual(createColabFixtureState())

    const seen: SyntheticProviderFixtureSpec[] = []
    const extraArguments: unknown[][] = []
    const factory = (spec: SyntheticProviderFixtureSpec, ...rest: unknown[]) => {
      seen.push(spec)
      extraArguments.push(rest)
      return syntheticProviderFixture(spec)
    }
    const injected = createFixture(factory)
    expect(seen).toHaveLength(1)
    expect(extraArguments).toEqual([[]])
    expect(deepFrozen(seen[0])).toBe(true)
    expect(exactImmutable(seen[0], true)).toBe(true)
    expect(Object.keys(seen[0] as unknown as Record<string, unknown>).sort()).toEqual(Object.keys(reference).sort())
    expect(seen[0]?.plugin).toBe(reference.plugin)
    expect(seen[0]?.accounts).toEqual(reference.accounts)
    expect(seen[0]?.state).toEqual(reference.state)
    expect(seen[0]?.inputs).toEqual(reference.inputs)
    expect(seen[0]?.expectedEffects).toEqual(reference.expectedEffects)
    expect(seen[0]?.fetch).toBe(reference.fetch)
    expect(seen[0]?.answerAsk).toBe(reference.answerAsk)
    expect(seen[0]?.mcp?.tools).toEqual(reference.mcp.tools)
    expect(seen[0]?.mcp?.call).toBe(reference.mcp.call)
    expect(isTrustedSyntheticFixture(injected)).toBe(true)
    expect(exactImmutable(injected)).toBe(true)
    expect(injected.kind).toBe("synthetic-provider-fixture")
    expect(injected.plugin).toBe(reference.plugin)
    expect(injected.accounts).toEqual(reference.accounts)
    expect(injected.state).toEqual(reference.state)
    expect(injected.inputs).toEqual(reference.inputs)
    expect(injected.expectedEffects).toEqual(reference.expectedEffects)
    expect(injected).not.toBe(colabSyntheticFixture)

    const tampered: unknown[] = [
      { ...injected, plugin: "other" },
      { ...injected, accounts: [...injected.accounts, { alias: "other", credential: "synthetic-other" }] },
      { ...injected, state: { ...injected.state, tampered: true } },
      { ...injected, inputs: { ...injected.inputs, plan_edit: { account: "work" } } },
      { ...injected, expectedEffects: { ...injected.expectedEffects, edit: COLAB_FIXTURE_EXPECTED_EFFECTS.cleanup } },
      { ...injected, uncertain: { method: "write" } },
      { ...injected, kind: "other-provider-fixture" },
    ]
    for (const wrong of tampered) expect(isTrustedSyntheticFixture(wrong)).toBe(false)
    expect(deepFrozen(seen[0])).toBe(true)
    expect(Object.keys(seen[0] as unknown as Record<string, unknown>).sort()).toEqual(Object.keys(reference).sort())
    expect(seen[0]?.accounts).toEqual(reference.accounts)
    expect(seen[0]?.state).toEqual(reference.state)
    expect(seen[0]?.inputs).toEqual(reference.inputs)
    expect(seen[0]?.expectedEffects).toEqual(reference.expectedEffects)
    expect(seen[0]?.fetch).toBe(reference.fetch)
    expect(seen[0]?.answerAsk).toBe(reference.answerAsk)
    expect(seen[0]?.mcp?.tools).toEqual(reference.mcp.tools)
    expect(seen[0]?.mcp?.call).toBe(reference.mcp.call)

    type Spec = SyntheticProviderFixtureSpec
    const publicMutations: Record<string, (spec: Spec) => unknown> = {
      identity: (spec) => ({ ...spec, plugin: "wrong-fixture-name" }),
      state: (spec) => ({ ...spec, state: { ...(spec.state ?? {}), unexpected: true } }),
      inputs: (spec) => ({ ...spec, inputs: { ...(spec.inputs ?? {}), extra_method: {} } }),
      uncertain: (spec) => ({ ...spec, uncertain: { method: "unexpected_method" } }),
      accounts: (spec) => ({ ...spec, accounts: [...(spec.accounts ?? []), { alias: "unrelated", profile: {} }] }),
      effects: (spec) => ({
        ...spec,
        expectedEffects: {
          ...(spec.expectedEffects ?? {}),
          extra_method: { operation: "unrelated", account: "work", target: "wrong", state: { path: ["wrong"], after: 1 } },
        },
      }),
    }
    for (const [name, mutate] of Object.entries(publicMutations)) {
      let calls = 0
      expect(
        () =>
          createFixture((spec) => {
            calls += 1
            return syntheticProviderFixture(mutate(spec) as Spec)
          }),
        name,
      ).toThrow()
      expect(calls, name).toBe(1)
    }

    const clone = createFixture((spec) => Object.freeze({ ...syntheticProviderFixture(spec) }) as SyntheticProviderFixture)
    expect(isTrustedSyntheticFixture(clone)).toBe(false)
    expect(clone.plugin).toBe(reference.plugin)

    const ownTrials = [
      "null-accounts",
      "hidden-uncertain",
      "extra-field",
      "hidden-symbol",
      "extra-undefined",
      "mutable-state",
      "nested-undefined",
      "accessor",
      "kind",
      "options",
      "mcpStatus",
      "sparse-accounts",
      "decorated-accounts",
    ]
    for (const trial of ownTrials) {
      let calls = 0
      let getters = 0
      expect(
        () =>
          createFixture((spec) => {
            calls += 1
            const value = syntheticProviderFixture(spec)
            const copy: Record<string, unknown> = { ...value }
            if (trial === "null-accounts") copy.accounts = null
            if (trial === "sparse-accounts") copy.accounts = Object.freeze(Array(value.accounts.length || 1))
            if (trial === "decorated-accounts") copy.accounts = Object.freeze(Object.assign([...value.accounts], { unexpected: true }))
            if (trial === "hidden-uncertain") Object.defineProperty(copy, "uncertain", { value: Object.freeze({ method: "extra" }) })
            if (trial === "extra-field") copy.extra = null
            if (trial === "hidden-symbol") Object.defineProperty(copy, Symbol("extra"), { value: true })
            if (trial === "extra-undefined") copy.uncertain = undefined
            if (trial === "mutable-state") copy.state = { ...value.state }
            if (trial === "nested-undefined") copy.inputs = Object.freeze({ ...value.inputs, extra: undefined })
            if (trial === "accessor") {
              Object.defineProperty(copy, "plugin", {
                get() {
                  getters += 1
                  return value.plugin
                },
                enumerable: true,
              })
            }
            if (trial === "kind") copy.kind = "replacement"
            if (trial === "options" || trial === "mcpStatus") copy[trial] = Object.freeze({ unrelated: true })
            return Object.freeze(copy) as unknown as SyntheticProviderFixture
          }),
        trial,
      ).toThrow()
      expect(calls, trial).toBe(1)
      expect(getters, trial).toBe(0)
    }

    const graphs = await loadKitFactoryGraphs()
    try {
      let declared: Spec | undefined
      const probeFixture = createFixture((spec) => {
        declared = spec
        return graphs.probe.mod.syntheticProviderFixture(spec)
      })
      expect(declared).toBeDefined()
      expect(exactImmutable(declared, true)).toBe(true)
      expect(graphs.probe.mod.isTrustedSyntheticFixture(probeFixture)).toBe(true)
      expect(isTrustedSyntheticFixture(probeFixture)).toBe(false)
      expect(graphs.clean.mod.isTrustedSyntheticFixture(probeFixture)).toBe(false)
      const observe = graphs.probe.observe
      if (observe === undefined) throw new Error("the instrumented fixture graph has no observer")
      const observed = observe(probeFixture)
      expect(observed.serialized).toEqual({
        plugin: reference.plugin,
        accounts: reference.accounts,
        state: reference.state,
        inputs: reference.inputs,
        expectedEffects: reference.expectedEffects,
        mcpTools: reference.mcp.tools,
        hasFetch: true,
        hasAnswerAsk: true,
        hasMcp: true,
        hasMcpCall: true,
      })
      expect(observed.adapters.fetch).toBe(reference.fetch)
      expect(observed.adapters.answerAsk).toBe(reference.answerAsk)
      expect(observed.adapters.mcpCall).toBe(reference.mcp.call)

      const exerciseState = structuredClone(reference.state) as Record<string, unknown>
      const exercisedEffects: unknown[] = []
      const exerciseContext = {
        state: exerciseState,
        account: "work",
        credentials: { ...COLAB_FIXTURE_CREDENTIALS },
        recordEffect(effect: unknown) {
          exercisedEffects.push(effect)
        },
      }
      const callHidden = async (name: string, ...args: unknown[]): Promise<unknown> => {
        const callback = observed.adapters[name]
        if (typeof callback !== "function") throw new Error(`the fixture did not retain its hidden ${name} callback`)
        return await Promise.resolve((callback as (...values: unknown[]) => unknown)(...args))
      }
      await expect(callHidden("answerAsk", { action: "colab.unknown_probe", resources: ["unknown:*"], probe: "refusal" })).resolves.toBe("deny")
      await expect(callHidden("mcpCall", { server: "unrelated-synthetic-server", account: "work", tool: "unknown_probe", arguments: {} }, exerciseContext)).rejects.toBeInstanceOf(Error)
      await expect(
        callHidden("fetch", { url: "https://synthetic.invalid/unknown_probe", method: "POST", headers: {}, body: "{}", json: {}, account: "work" }, exerciseContext),
      ).rejects.toBeInstanceOf(Error)
      expect(exercisedEffects).toEqual([])
      expect(exerciseState).toEqual(reference.state)

      const cleanFixture = createFixture(graphs.clean.mod.syntheticProviderFixture)
      expect(graphs.clean.mod.isTrustedSyntheticFixture(cleanFixture)).toBe(true)
      expect(isTrustedSyntheticFixture(cleanFixture)).toBe(false)
      expect(graphs.probe.mod.isTrustedSyntheticFixture(cleanFixture)).toBe(false)
      expect(exactImmutable(cleanFixture)).toBe(true)
      expect(cleanFixture.plugin).toBe(reference.plugin)
      expect(cleanFixture.accounts).toEqual(reference.accounts)
      expect(cleanFixture.state).toEqual(reference.state)
      expect(cleanFixture.inputs).toEqual(reference.inputs)
      expect(cleanFixture.expectedEffects).toEqual(reference.expectedEffects)

      const hiddenMutations: Record<string, (spec: Spec) => Spec> = {
        fetch: (spec) => ({ ...spec, fetch: () => ({ status: 200, body: {} }) }),
        answerAsk: (spec) => ({ ...spec, answerAsk: () => "approve" }),
        mcpCall: (spec) => ({ ...spec, mcp: { ...(spec.mcp ?? { tools: [] }), call: () => null } }),
        tools: (spec) => ({ ...spec, mcp: { ...(spec.mcp ?? { tools: [] }), tools: [] } }),
      }
      const originalCallbacks = { fetch: reference.fetch, answerAsk: reference.answerAsk, mcpCall: reference.mcp.call }
      for (const [name, mutate] of Object.entries(hiddenMutations)) {
        let originalSpec: Spec | undefined
        const substituted = createFixture((spec) => {
          originalSpec = spec
          return graphs.probe.mod.syntheticProviderFixture(mutate(spec))
        })
        expect(originalSpec, name).toBeDefined()
        expect(exactImmutable(originalSpec, true), name).toBe(true)
        expect(
          { fetch: originalSpec?.fetch, answerAsk: originalSpec?.answerAsk, mcpCall: originalSpec?.mcp?.call },
          `${name} original spec`,
        ).toEqual(originalCallbacks)
        const changed = observe(substituted)
        const callbacksOK =
          changed.adapters.fetch === reference.fetch && changed.adapters.answerAsk === reference.answerAsk && changed.adapters.mcpCall === reference.mcp.call
        const toolsOK = sameJson(changed.serialized.mcpTools, reference.mcp.tools)
        expect(callbacksOK && toolsOK, `${name} substitution must be visible to the owning kit`).toBe(false)
      }
    } finally {
      graphs.dispose()
    }
  })

  test("drives the real Vertex and Colab clients over fetch, preserves caller values, and checks exact driven transitions", async () => {
    {
      const { state, effects, attempts, env } = await operations({ account: "ent" })
      const before = structuredClone(state)
      const vertex = createVertex(env, { retryDelayMs: 0 })
      const found = await vertex.getSchedule("ent", COLAB_FIXTURE_SCHEDULE_RESUME, new AbortController().signal)
      expect(found?.state).toBe("PAUSED")
      expect(effects).toEqual([])
      expect(attempts).toHaveLength(1)
      expect(state).toEqual(before)
      await vertex.resumeSchedule("ent", COLAB_FIXTURE_SCHEDULE_RESUME, new AbortController().signal)
      expect(attempts).toHaveLength(2)
      expect(effectProblems(effects, before, state, COLAB_FIXTURE_EXPECTED_EFFECTS.write)).toEqual([])
      expect(effects[0]?.detail).toMatchObject({ scheduleName: COLAB_FIXTURE_SCHEDULE_RESUME, from: "PAUSED", to: "ACTIVE" })
    }
    {
      const { state, effects, attempts, env } = await operations({ account: "ent" })
      const before = structuredClone(state)
      const vertex = createVertex(env, { retryDelayMs: 0 })
      expect((await vertex.getJob("ent", COLAB_FIXTURE_JOB_DELETE, new AbortController().signal))?.name).toBe(COLAB_FIXTURE_JOB_DELETE)
      expect(effects).toEqual([])
      expect(attempts).toHaveLength(1)
      await vertex.deleteJob("ent", COLAB_FIXTURE_JOB_DELETE, new AbortController().signal)
      expect(attempts).toHaveLength(2)
      expect(effectProblems(effects, before, state, COLAB_FIXTURE_EXPECTED_EFFECTS.delete)).toEqual([])
    }
    {
      const { state, effects, attempts, env } = await operations({ account: "ent" })
      const before = structuredClone(state)
      const vertex = createVertex(env, { retryDelayMs: 0 })
      await vertex.pauseSchedule("ent", COLAB_FIXTURE_SCHEDULE_PAUSE, new AbortController().signal)
      expect(attempts).toHaveLength(1)
      expect(effectProblems(effects, before, state, COLAB_FIXTURE_EXPECTED_EFFECTS.pause)).toEqual([])
    }
    {
      const { state, effects, attempts, env } = await operations({ account: "personal" })
      const before = structuredClone(state)
      const colab = createColabApi(env, { retryDelaysMs: [], operationPollMs: 0 })
      await colab.deleteRuntime("personal", COLAB_FIXTURE_CLEANUP_RUNTIME, new AbortController().signal)
      expect(attempts).toHaveLength(1)
      expect(effectProblems(effects, before, state, COLAB_FIXTURE_EXPECTED_EFFECTS.cleanup)).toEqual([])
    }
    {
      const { state, effects, attempts, env } = await operations({ account: "work" })
      const before = structuredClone(state)
      const colab = createColabApi(env, { retryDelaysMs: [], operationPollMs: 0 })
      const runtimeId = "oc-fixture-created-runtime"
      const requestId = "request-fixture-1"
      const answer = await colab.createRuntime("work", { runtimeId, spec: COLAB_FIXTURE_CPU, requestId, waitMs: 1000 }, new AbortController().signal)
      expect(answer.runtime?.name).toBe(`runtimes/${runtimeId}`)
      expect(attempts).toHaveLength(1)
      expect(effects).toHaveLength(1)
      expect(effects[0]).toMatchObject({ operation: "colaboratory.runtimes.create", account: "work", target: runtimeId, detail: { requestId } })
      const workRuntimes = (state.accounts as Record<string, Record<string, Record<string, Record<string, unknown>>>>).work?.runtimes ?? {}
      expect(workRuntimes[runtimeId]?.spec).toEqual(COLAB_FIXTURE_CPU)
      expect(state).not.toEqual(before)
    }
  })

  test("rejects malformed fetch requests, wrong aliases, foreign projects and wrong payloads, with attempts separate from effects", async () => {
    const state = createColabFixtureState()
    const before = structuredClone(state)
    const attempts: SyntheticFetchRequest[] = []
    const invoke = async (input: SyntheticFetchRequest, contextAccount = input.account ?? "work") => {
      attempts.push(input)
      const effects: SyntheticEffectInput[] = []
      const failure = await callColabFetch(input, contextFor(state, contextAccount, effects)).catch((error: unknown) => error)
      return { failure, effects }
    }
    const rejected = async (input: SyntheticFetchRequest, contextAccount = input.account ?? "work") => {
      const { failure, effects } = await invoke(input, contextAccount)
      expect(failure, input.url).toBeInstanceOf(Error)
      expect(effects).toEqual([])
      expect(state).toEqual(before)
    }
    await rejected(request("https://storage.googleapis.com/storage/v1/b/fixture-bucket/o", "GET", "work"))
    await rejected(request("https://us-central1-aiplatform.googleapis.com/v1/projects/other-proj/locations/us-central1/schedules/fixture-schedule-resume:resume", "POST", "ent", {}))
    await rejected(request("https://us-central1-aiplatform.googleapis.com/v1/projects/other-proj/locations/us-central1/notebookExecutionJobs/fixture-job-delete", "GET", "ent"))
    await rejected(request("https://europe-west4-aiplatform.googleapis.com/v1/projects/fixture-proj/locations/europe-west4/schedules/fixture-schedule-resume:resume", "POST", "ent", {}))
    await rejected(request(`https://us-central1-aiplatform.googleapis.com/v1/projects/fixture-proj/locations/us-central1/schedules/fixture-schedule-resume:resume`, "POST", "work", {}))
    await rejected(request(`https://us-central1-aiplatform.googleapis.com/v1/projects/fixture-proj/locations/us-central1/schedules/fixture-schedule-resume:resume`, "POST", "ent", {}, { authorization: "Bearer wrong-token" }))
    await rejected(request(`https://us-central1-aiplatform.googleapis.com/v1/projects/fixture-proj/locations/us-central1/schedules/fixture-schedule-resume:resume?extra=1`, "POST", "ent", {}))
    await rejected(request(`https://us-central1-aiplatform.googleapis.com/v1/projects/fixture-proj/locations/us-central1/schedules/fixture-schedule-resume:resume`, "POST", "ent", { extra: true }))
    await rejected(request(`https://us-central1-aiplatform.googleapis.com/v1/projects/fixture-proj/locations/us-central1/schedules/fixture-schedule-resume:resume`, "POST", "ent", {}, { authorization: "Bearer synthetic-colab-work" }))
    await rejected(request(`https://us-central1-aiplatform.googleapis.com/v1/projects/fixture-proj/locations/us-central1/schedules/fixture-schedule-resume:resume`, "POST", "ent", {}), "work")
    await rejected(request(`https://colaboratory.googleapis.com/v1beta/runtimes?runtimeId=oc-fixture-created&requestId=req&extra=1`, "POST", "work", { runtimeSpec: { ...COLAB_FIXTURE_CPU, extra: true } }))
    await rejected(request(`https://colaboratory.googleapis.com/v1beta/runtimes?runtimeId=oc-fixture-created`, "POST", "work", { runtimeSpec: COLAB_FIXTURE_CPU }))
    await rejected(request(`https://colaboratory.googleapis.com/v1beta/runtimes?runtimeId=oc-fixture-null&requestId=req-null`, "POST", "work", { runtimeSpec: { variant: null, shape: null, accelerator: null } }))
    await rejected(request(`https://colaboratory.googleapis.com/v1beta/runtimes?runtimeId=oc-fixture-array-variant&requestId=req-array-variant`, "POST", "work", { runtimeSpec: { variant: ["VARIANT_CPU"], shape: "SHAPE_STANDARD", accelerator: "NONE" } }))
    await rejected(request(`https://colaboratory.googleapis.com/v1beta/runtimes?runtimeId=oc-fixture-array-shape&requestId=req-array-shape`, "POST", "work", { runtimeSpec: { variant: "VARIANT_CPU", shape: ["SHAPE_STANDARD"], accelerator: "NONE" } }))
    await rejected(request(`https://colaboratory.googleapis.com/v1beta/runtimes?runtimeId=oc-fixture-array-accelerator&requestId=req-array-accelerator`, "POST", "work", { runtimeSpec: { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: ["NONE"] } }))
    await rejected(request(`https://colaboratory.googleapis.com/v1beta/runtimes?runtimeId=oc-fixture-bad&requestId=req-bad`, "POST", "work", { runtimeSpec: { variant: "VARIANT_UNKNOWN", shape: "SHAPE_STANDARD", accelerator: "NONE" } }))
    await rejected(request(`https://colaboratory.googleapis.com/v1beta/runtimes/oc-fixture-runtime`, "DELETE", "work", { unexpected: 1 }))
    const noAuth: SyntheticFetchRequest = { ...request(`https://colaboratory.googleapis.com/v1beta/runtimes`, "GET", "work"), headers: {} }
    await rejected(noAuth)
    await rejected({ ...request(`https://colaboratory.googleapis.com/v1beta/runtimes`, "GET", "work"), extra: true } as SyntheticFetchRequest)
    expect(attempts).toHaveLength(20)
    const { failure: notFoundFailure, effects: notFoundEffects } = await invoke(
      request(`https://us-central1-aiplatform.googleapis.com/v1/projects/fixture-proj/locations/us-central1/schedules/missing-schedule`, "GET", "ent"),
      "ent",
    )
    expect(notFoundFailure).toMatchObject({ status: 404 })
    expect(notFoundEffects).toEqual([])
    expect(attempts).toHaveLength(21)
    expect(state).toEqual(before)
  })

  test("lists and reads all eight MCP tools with exact answers, leaves personal state unchanged, and rejects wrong servers, aliases, tools, projects and extra arguments", async () => {
    const reference = colabFixtureReference()
    const state = structuredClone(reference.state) as Record<string, unknown>
    const before = structuredClone(state)
    const effects: SyntheticEffectInput[] = []
    const attempts: Parameters<typeof callColabMcp>[0][] = []
    const invoke = async (call: Parameters<typeof callColabMcp>[0], active = "ent") => {
      attempts.push(call)
      return callColabMcp(call, contextFor(state, active, effects))
    }
    const ent = (state.accounts as Record<string, Record<string, unknown>>).ent as Record<string, Record<string, unknown>>
    const entJobs = ent.jobs as Record<string, Record<string, unknown>>
    const entSchedules = ent.schedules as Record<string, Record<string, unknown>>
    const entTemplates = ent.templates as Record<string, Record<string, unknown>>
    const entRuntimes = ent.runtimes as Record<string, Record<string, unknown>>
    const expectedEnt: Record<string, unknown> = {
      notebook_execution_list_jobs: { jobs: [entJobs[COLAB_FIXTURE_JOB_DELETE]] },
      notebook_execution_get_job: { job: entJobs[COLAB_FIXTURE_JOB_DELETE] },
      list_notebook_execution_schedules: { schedules: [rawSchedule(entSchedules[COLAB_FIXTURE_SCHEDULE_RESUME]!), rawSchedule(entSchedules[COLAB_FIXTURE_SCHEDULE_PAUSE]!)] },
      get_notebook_execution_schedule: { schedule: rawSchedule(entSchedules[COLAB_FIXTURE_SCHEDULE_PAUSE]!) },
      get_operation: { operation: { name: "operations/fixture-operation", done: true } },
      colab_enterprise_list_notebook_runtime_templates: { templates: [entTemplates[COLAB_FIXTURE_ENTERPRISE_TEMPLATE]] },
      colab_enterprise_list_notebook_runtimes: { runtimes: [entRuntimes[COLAB_FIXTURE_ENTERPRISE_RUNTIME]] },
      colab_enterprise_get_notebook_runtime: { runtime: entRuntimes[COLAB_FIXTURE_ENTERPRISE_RUNTIME] },
    }
    for (const tool of COLAB_MCP_TOOLS) {
      const answer = await invoke({ server: "colab-ent", account: "ent", tool: tool.name, arguments: structuredClone(tool.arguments ?? {}) })
      expect(answer, tool.name).toEqual(expectedEnt[tool.name])
      expect(answer, tool.name).not.toBeNull()
      expect(effects, tool.name).toEqual([])
      expect(state, tool.name).toEqual(before)
    }
    expect(attempts).toHaveLength(8)
    const referenceState = (reference.state ?? {}) as Record<string, Record<string, unknown>>
    const personalState = (referenceState.accounts as Record<string, Record<string, unknown>>).personal as Record<string, Record<string, unknown>>
    const expectedPersonal: Record<string, unknown> = {
      notebook_execution_list_jobs: { jobs: [] },
      notebook_execution_get_job: { job: null },
      list_notebook_execution_schedules: { schedules: [] },
      get_notebook_execution_schedule: { schedule: null },
      get_operation: { operation: { name: "operations/fixture-operation", done: true } },
      colab_enterprise_list_notebook_runtime_templates: { templates: [] },
      colab_enterprise_list_notebook_runtimes: { runtimes: [personalState.runtimes?.[COLAB_FIXTURE_CLEANUP_RUNTIME]] },
      colab_enterprise_get_notebook_runtime: { runtime: null },
    }
    for (const tool of COLAB_MCP_TOOLS) {
      const answer = await invoke({ server: "colab-personal", account: "personal", tool: tool.name, arguments: structuredClone(tool.arguments ?? {}) }, "personal")
      expect(answer, `personal ${tool.name}`).toEqual(expectedPersonal[tool.name])
      expect(state, `personal ${tool.name}`).toEqual(before)
    }
    expect(Object.keys((state.accounts as Record<string, Record<string, unknown>>).personal ?? {})).toEqual(["runtimes", "runs"])
    expect(attempts).toHaveLength(16)
    const rejected = async (call: Parameters<typeof callColabMcp>[0], active = "ent") => {
      const failure = await invoke(call, active).catch((error: unknown) => error)
      expect(failure).toBeInstanceOf(Error)
      expect(effects).toEqual([])
      expect(state).toEqual(before)
    }
    await rejected({ server: "colab-work", account: "ent", tool: "notebook_execution_list_jobs", arguments: {} })
    await rejected({ server: "foreign", account: "ent", tool: "notebook_execution_list_jobs", arguments: {} })
    await rejected({ server: "colab-ent", account: "personal", tool: "notebook_execution_list_jobs", arguments: {} })
    await rejected({ server: "colab-ent", tool: "notebook_execution_list_jobs", arguments: {} }, "work")
    await rejected({ server: "colab-ent", account: "ent", tool: "create_notebook", arguments: {} })
    await rejected({ server: "colab-ent", account: "ent", tool: "notebook_execution_list_jobs", arguments: { parent: "projects/fixture-proj/locations/us-central1", extra: true } })
    await rejected({ server: "colab-ent", account: "ent", tool: "notebook_execution_get_job", arguments: {} })
    await rejected({ server: "colab-ent", account: "ent", tool: "notebook_execution_list_jobs", arguments: { pageSize: "many" } })
    await rejected({ server: "colab-ent", account: "ent", tool: "notebook_execution_list_jobs", arguments: undefined as never })
    await rejected({ server: "colab-ent", account: "ent", tool: "notebook_execution_list_jobs", arguments: { parent: "projects/other-proj/locations/us-central1" } })
    await rejected({ server: "colab-ent", account: "ent", tool: "notebook_execution_get_job", arguments: { name: "projects/other-proj/locations/us-central1/notebookExecutionJobs/fixture-job-delete" } })
    await rejected({ server: "colab-ent", account: "ent", tool: "get_notebook_execution_schedule", arguments: { name: "projects/other-proj/locations/us-central1/schedules/fixture-schedule-pause" } })
    await rejected({ server: "colab-ent", account: "ent", tool: "colab_enterprise_get_notebook_runtime", arguments: { name: "projects/other-proj/locations/us-central1/notebookRuntimes/fixture-runtime" } })
    await rejected({ server: "colab-ent", account: "ent", tool: "get_operation", arguments: { name: "operations/missing-operation" } })
    await rejected({ server: "colab-ent", account: "ent", tool: "get_operation", arguments: { name: "operations/foreign-operation" } })
    await rejected({ server: "colab-ent", account: "ent", tool: "get_operation", arguments: { name: "projects/other-proj/locations/us-central1/operations/fixture-operation" } })
    expect(attempts).toHaveLength(32)
  })

  test("answers asks deterministically, counts attempts including malformed and refused, and catches wrong result, account, target, duplicate, missing and state controls", async () => {
    expect(colabAnswerAsk({ action: "colab.write", resources: ["*"], probe: "refusal" })).toBe("deny")
    for (const probe of ["normal", "approval", "repeat", "uncertain"] as const) {
      expect(colabAnswerAsk({ action: "colab.write", resources: ["*"], probe })).toBe("approve")
    }
    const state = createColabFixtureState()
    const before = structuredClone(state)
    const effects: SyntheticEffectInput[] = []
    const attempts: SyntheticFetchRequest[] = []
    const context = contextFor(state, "ent", effects)
    const pauseRequest = request(`https://us-central1-aiplatform.googleapis.com/v1/${COLAB_FIXTURE_SCHEDULE_PAUSE}:pause`, "POST", "ent", {})
    attempts.push(pauseRequest)
    await callColabFetch(pauseRequest, context)
    const expected = COLAB_FIXTURE_EXPECTED_EFFECTS.pause
    expect(effectProblems(effects, before, state, expected)).toEqual([])
    expect(attempts).toHaveLength(1)
    const effect = effects[0]
    if (effect === undefined) throw new Error("the pause effect was not recorded")
    expect(effectProblems([], before, state, expected).join(" ")).toContain("not exactly one")
    expect(effectProblems([effect, effect], before, state, expected).join(" ")).toContain("not exactly one")
    expect(effectProblems([{ ...effect, operation: "wrong.operation" }], before, state, expected).join(" ")).toContain("operation")
    expect(effectProblems([{ ...effect, account: "work" }], before, state, expected).join(" ")).toContain("account")
    expect(effectProblems([{ ...effect, target: "wrong-target" }], before, state, expected).join(" ")).toContain("target")
    const tampered = structuredClone(state)
    ;(tampered.accounts as Record<string, Record<string, Record<string, Record<string, unknown>>>>).ent!.jobs[COLAB_FIXTURE_JOB_DELETE]!.displayName = "Tampered"
    expect(effectProblems(effects, before, tampered, expected).join(" ")).toContain("outside")
    const wrongValue = structuredClone(state)
    ;(wrongValue.accounts as Record<string, Record<string, Record<string, Record<string, unknown>>>>).ent!.schedules[COLAB_FIXTURE_SCHEDULE_PAUSE]!.state = "COMPLETED"
    expect(effectProblems(effects, before, wrongValue, expected).join(" ")).toContain("after state differs")
    expect(effectProblems(effects, before, state, undefined).join(" ")).toContain("no expected effect")

    const malformedRequest = request(`https://us-central1-aiplatform.googleapis.com/v1/${COLAB_FIXTURE_SCHEDULE_PAUSE}:pause`, "POST", "ent", { extra: true })
    attempts.push(malformedRequest)
    const malformed = await callColabFetch(malformedRequest, context).catch((error: unknown) => error)
    expect(malformed).toBeInstanceOf(Error)
    expect(attempts).toHaveLength(2)
    expect(effects).toHaveLength(1)
    const missingRequest = request(`https://us-central1-aiplatform.googleapis.com/v1/${COLAB_FIXTURE_SCHEDULE_PAUSE}:pause`, "POST", "ent", {})
    attempts.push(missingRequest)
    const missing = await callColabFetch(missingRequest, context)
    expect(missing.status).toBe(400)
    expect(attempts).toHaveLength(3)
    expect(effects).toHaveLength(1)

    const uncertainState = createColabFixtureState()
    const uncertainBefore = structuredClone(uncertainState)
    const uncertainEffects: SyntheticEffectInput[] = []
    const uncertainAttempts: SyntheticFetchRequest[] = []
    const uncertainContext: SyntheticProviderContext = {
      state: uncertainState,
      account: "ent",
      credentials: { ...COLAB_FIXTURE_CREDENTIALS },
      recordEffect(input) {
        uncertainEffects.push(input)
        throw Object.assign(new Error("uncertain provider outcome"), { name: "SyntheticUncertainError" })
      },
    }
    const uncertainRequest = request(`https://us-central1-aiplatform.googleapis.com/v1/${COLAB_FIXTURE_SCHEDULE_PAUSE}:pause`, "POST", "ent", {})
    uncertainAttempts.push(uncertainRequest)
    const failure = await callColabFetch(uncertainRequest, uncertainContext).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).name).toBe("SyntheticUncertainError")
    expect(uncertainAttempts).toHaveLength(1)
    expect(uncertainEffects).toHaveLength(1)
    expect(effectProblems(uncertainEffects, uncertainBefore, uncertainState, expected)).toEqual([])
    const uncertainAfter = structuredClone(uncertainState)
    uncertainAttempts.push(uncertainRequest)
    const replayAfterUncertain = await callColabFetch(uncertainRequest, { ...uncertainContext, recordEffect() {} }).catch((error: unknown) => error)
    expect(replayAfterUncertain).toMatchObject({ status: 400 })
    expect(uncertainAttempts).toHaveLength(2)
    expect(uncertainEffects).toHaveLength(1)
    expect(uncertainState).toEqual(uncertainAfter)
  })
})
