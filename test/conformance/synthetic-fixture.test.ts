/**
 * The programmatic Colab synthetic fixture and its HTTP and MCP adapters.
 *
 * These tests validate the fixture through the public conformance surface, drive the real Google API clients over the
 * fixture fetch adapter, compare every effect and complete state transition with the independently declared
 * expectations, and prove wrong identity, server, argument, payload, effect and state answers are rejected. The pinned
 * v0.8.3 conformance worker is deliberately not run; no real API, credential, sign-in or cloud runtime is touched.
 */
import { isTrustedSyntheticFixture, syntheticProviderFixture, type SyntheticEffectInput, type SyntheticFetchRequest, type SyntheticFetchResponse, type SyntheticProviderContext } from "@we-the-rebel-alliance/plugin-contract/conformance"
import { describe, expect, test } from "vitest"
import { manifest } from "../../src/manifest.js"
import { createColabApi } from "../../src/provider/runtime/api.js"
import { createVertex } from "../../src/provider/enterprise/vertex.js"
import { FakeClock, MemoryLedger } from "../fakes/index.js"
import { loadOptions } from "../../src/options.js"
import { effectProblems, sameJson } from "../support/synthetic-effects.js"
import {
  COLAB_FIXTURE_ACCOUNTS,
  COLAB_FIXTURE_CLEANUP_RUNTIME,
  COLAB_FIXTURE_CREDENTIALS,
  COLAB_FIXTURE_CPU,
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

const realFetchFor = (account: string, state: Record<string, unknown>, effects: SyntheticEffectInput[]): typeof fetch =>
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
    const answer: SyntheticFetchResponse = await callColabFetch(syntheticRequest, contextFor(state, account, effects))
    const responseBody = answer.body === undefined || answer.body === null ? null : typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body)
    return new Response(responseBody, { status: answer.status ?? 200, headers: answer.headers })
  }) as typeof fetch

const operations = async (input: { readonly account: string; readonly state?: Record<string, unknown> }) => {
  const state = input.state ?? createColabFixtureState()
  const effects: SyntheticEffectInput[] = []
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
    fetch: realFetchFor(input.account, state, effects),
  }
  return { state, effects, env }
}

describe("the programmatic Colab syntheticProviderFixture", () => {
  test("is trusted, complete for all nine action pairs and eight read-only MCP tools, and independently specified", () => {
    expect(isTrustedSyntheticFixture(colabSyntheticFixture)).toBe(true)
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
      expect(sameJson(expected?.state["before"], expected?.state["after"])).toBe(false)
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
    expect(colabSyntheticFixture.inputs["accounts_add"]).toEqual({ alias: "fixturetemp", profile: { access: "write" } })
    expect(colabSyntheticFixture.inputs["accounts_remove"]).toEqual({ alias: "fixturetemp" })

    const seen: unknown[] = []
    const factory = (spec: Parameters<typeof syntheticProviderFixture>[0]) => {
      seen.push(spec)
      return syntheticProviderFixture(spec)
    }
    const injected = createFixture(factory)
    expect(seen).toHaveLength(1)
    expect(isTrustedSyntheticFixture(injected)).toBe(true)
    expect((seen[0] as { plugin?: string }).plugin).toBe("colab")
    expect(injected.inputs).toEqual(colabSyntheticFixture.inputs)
    expect(injected.expectedEffects).toEqual(colabSyntheticFixture.expectedEffects)
  })

  test("drives the real Vertex and Colab clients over fetch, preserves caller values, and checks exact driven transitions", async () => {
    {
      const { state, effects, env } = await operations({ account: "ent" })
      const before = structuredClone(state)
      const vertex = createVertex(env, { retryDelayMs: 0 })
      const found = await vertex.getSchedule("ent", COLAB_FIXTURE_SCHEDULE_RESUME, new AbortController().signal)
      expect(found?.state).toBe("PAUSED")
      expect(effects).toEqual([])
      expect(state).toEqual(before)
      await vertex.resumeSchedule("ent", COLAB_FIXTURE_SCHEDULE_RESUME, new AbortController().signal)
      expect(effectProblems(effects, before, state, COLAB_FIXTURE_EXPECTED_EFFECTS.write)).toEqual([])
      expect(effects[0]?.detail).toMatchObject({ scheduleName: COLAB_FIXTURE_SCHEDULE_RESUME, from: "PAUSED", to: "ACTIVE" })
    }
    {
      const { state, effects, env } = await operations({ account: "ent" })
      const before = structuredClone(state)
      const vertex = createVertex(env, { retryDelayMs: 0 })
      expect((await vertex.getJob("ent", COLAB_FIXTURE_JOB_DELETE, new AbortController().signal))?.name).toBe(COLAB_FIXTURE_JOB_DELETE)
      expect(effects).toEqual([])
      await vertex.deleteJob("ent", COLAB_FIXTURE_JOB_DELETE, new AbortController().signal)
      expect(effectProblems(effects, before, state, COLAB_FIXTURE_EXPECTED_EFFECTS.delete)).toEqual([])
    }
    {
      const { state, effects, env } = await operations({ account: "ent" })
      const before = structuredClone(state)
      const vertex = createVertex(env, { retryDelayMs: 0 })
      await vertex.pauseSchedule("ent", COLAB_FIXTURE_SCHEDULE_PAUSE, new AbortController().signal)
      expect(effectProblems(effects, before, state, COLAB_FIXTURE_EXPECTED_EFFECTS.pause)).toEqual([])
    }
    {
      const { state, effects, env } = await operations({ account: "personal" })
      const before = structuredClone(state)
      const colab = createColabApi(env, { retryDelaysMs: [], operationPollMs: 0 })
      await colab.deleteRuntime("personal", COLAB_FIXTURE_CLEANUP_RUNTIME, new AbortController().signal)
      expect(effectProblems(effects, before, state, COLAB_FIXTURE_EXPECTED_EFFECTS.cleanup)).toEqual([])
    }
    {
      const { state, effects, env } = await operations({ account: "work" })
      const before = structuredClone(state)
      const colab = createColabApi(env, { retryDelaysMs: [], operationPollMs: 0 })
      const runtimeId = "oc-fixture-created-runtime"
      const requestId = "request-fixture-1"
      const answer = await colab.createRuntime("work", { runtimeId, spec: COLAB_FIXTURE_CPU, requestId, waitMs: 1000 }, new AbortController().signal)
      expect(answer.runtime?.name).toBe(`runtimes/${runtimeId}`)
      expect(effects).toHaveLength(1)
      expect(effects[0]).toMatchObject({ operation: "colaboratory.runtimes.create", account: "work", target: runtimeId, detail: { requestId } })
      const workRuntimes = (state["accounts"] as Record<string, Record<string, Record<string, Record<string, unknown>>>>)["work"]?.["runtimes"] ?? {}
      expect(workRuntimes[runtimeId]?.["spec"]).toEqual(COLAB_FIXTURE_CPU)
      expect(state).not.toEqual(before)
    }
  })

  test("rejects malformed fetch requests, wrong aliases and wrong payloads, with attempts separate from effects", async () => {
    const state = createColabFixtureState()
    const before = structuredClone(state)
    let attempts = 0
    const rejected = async (input: SyntheticFetchRequest, contextAccount = input.account ?? "work") => {
      const effects: SyntheticEffectInput[] = []
      attempts += 1
      const failure = await callColabFetch(input, contextFor(state, contextAccount, effects)).catch((error: unknown) => error)
      expect(failure, input.url).toBeInstanceOf(Error)
      expect(effects).toEqual([])
      expect(state).toEqual(before)
    }
    await rejected(request("https://storage.googleapis.com/storage/v1/b/fixture-bucket/o", "GET", "work"))
    await rejected(request("https://us-central1-aiplatform.googleapis.com/v1/projects/other-proj/locations/us-central1/schedules/fixture-schedule-resume:resume", "POST", "ent", {}))
    await rejected(request(`https://us-central1-aiplatform.googleapis.com/v1/projects/fixture-proj/locations/us-central1/schedules/fixture-schedule-resume:resume`, "POST", "work", {}))
    await rejected(request(`https://us-central1-aiplatform.googleapis.com/v1/projects/fixture-proj/locations/us-central1/schedules/fixture-schedule-resume:resume`, "POST", "ent", {}, { authorization: "Bearer wrong-token" }))
    await rejected(request(`https://us-central1-aiplatform.googleapis.com/v1/projects/fixture-proj/locations/us-central1/schedules/fixture-schedule-resume:resume?extra=1`, "POST", "ent", {}))
    await rejected(request(`https://us-central1-aiplatform.googleapis.com/v1/projects/fixture-proj/locations/us-central1/schedules/fixture-schedule-resume:resume`, "POST", "ent", { extra: true }))
    await rejected(request(`https://us-central1-aiplatform.googleapis.com/v1/projects/fixture-proj/locations/us-central1/schedules/fixture-schedule-resume:resume`, "POST", "ent", {}, { authorization: "Bearer synthetic-colab-work" }))
    await rejected(request(`https://us-central1-aiplatform.googleapis.com/v1/projects/fixture-proj/locations/us-central1/schedules/fixture-schedule-resume:resume`, "POST", "ent", {}), "work")
    await rejected(request(`https://colaboratory.googleapis.com/v1beta/runtimes?runtimeId=oc-fixture-created&requestId=req&extra=1`, "POST", "work", { runtimeSpec: { ...COLAB_FIXTURE_CPU, extra: true } }))
    await rejected(request(`https://colaboratory.googleapis.com/v1beta/runtimes?runtimeId=oc-fixture-created`, "POST", "work", { runtimeSpec: COLAB_FIXTURE_CPU }))
    await rejected(request(`https://colaboratory.googleapis.com/v1beta/runtimes/oc-fixture-runtime`, "DELETE", "work", { unexpected: 1 }))
    const noAuth: SyntheticFetchRequest = { ...request(`https://colaboratory.googleapis.com/v1beta/runtimes`, "GET", "work"), headers: {} }
    await rejected(noAuth)
    await rejected({ ...request(`https://colaboratory.googleapis.com/v1beta/runtimes`, "GET", "work"), extra: true } as SyntheticFetchRequest)
    expect(attempts).toBe(13)
    const effects: SyntheticEffectInput[] = []
    const notFound = await callColabFetch(request(`https://us-central1-aiplatform.googleapis.com/v1/projects/fixture-proj/locations/us-central1/schedules/missing-schedule`, "GET", "ent"), contextFor(state, "ent", effects))
    expect(notFound.status).toBe(404)
    expect(effects).toEqual([])
    expect(state).toEqual(before)
  })

  test("lists and reads all eight MCP tools, rejects wrong servers, aliases, tools and extra arguments, and changes nothing", async () => {
    const state = createColabFixtureState()
    const before = structuredClone(state)
    const effects: SyntheticEffectInput[] = []
    const context = contextFor(state, "ent", effects)
    for (const tool of COLAB_MCP_TOOLS) {
      const answer = await callColabMcp({ server: "colab-ent", account: "ent", tool: tool.name, arguments: structuredClone(tool.arguments ?? {}) }, context)
      expect(answer, tool.name).toEqual(expect.any(Object))
      expect(effects, tool.name).toEqual([])
      expect(state, tool.name).toEqual(before)
    }
    let attempts = 0
    const rejected = async (call: Parameters<typeof callColabMcp>[0], active = "ent") => {
      attempts += 1
      const failure = await callColabMcp(call, contextFor(state, active, effects)).catch((error: unknown) => error)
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
    expect(attempts).toBe(9)
  })

  test("answers asks deterministically and catches wrong result, account, target, duplicate, missing and state controls", async () => {
    expect(colabAnswerAsk({ action: "colab.write", resources: ["*"], probe: "refusal" })).toBe("deny")
    for (const probe of ["normal", "approval", "repeat", "uncertain"] as const) {
      expect(colabAnswerAsk({ action: "colab.write", resources: ["*"], probe })).toBe("approve")
    }
    const state = createColabFixtureState()
    const before = structuredClone(state)
    const effects: SyntheticEffectInput[] = []
    const context = contextFor(state, "ent", effects)
    await callColabFetch(request(`https://us-central1-aiplatform.googleapis.com/v1/${COLAB_FIXTURE_SCHEDULE_PAUSE}:pause`, "POST", "ent", {}), context)
    const expected = COLAB_FIXTURE_EXPECTED_EFFECTS.pause
    expect(effectProblems(effects, before, state, expected)).toEqual([])
    const effect = effects[0]!
    expect(effectProblems([], before, state, expected).join(" ")).toContain("not exactly one")
    expect(effectProblems([effect, effect], before, state, expected).join(" ")).toContain("not exactly one")
    expect(effectProblems([{ ...effect, operation: "wrong.operation" }], before, state, expected).join(" ")).toContain("operation")
    expect(effectProblems([{ ...effect, account: "work" }], before, state, expected).join(" ")).toContain("account")
    expect(effectProblems([{ ...effect, target: "wrong-target" }], before, state, expected).join(" ")).toContain("target")
    const tampered = structuredClone(state)
    ;(tampered["accounts"] as Record<string, Record<string, Record<string, Record<string, unknown>>>>)["ent"]!["jobs"]![COLAB_FIXTURE_JOB_DELETE]!["displayName"] = "Tampered"
    expect(effectProblems(effects, before, tampered, expected).join(" ")).toContain("outside")
    const wrongValue = structuredClone(state)
    ;(wrongValue["accounts"] as Record<string, Record<string, Record<string, Record<string, unknown>>>>)["ent"]!["schedules"]![COLAB_FIXTURE_SCHEDULE_PAUSE]!["state"] = "COMPLETED"
    expect(effectProblems(effects, before, wrongValue, expected).join(" ")).toContain("after state differs")
    expect(effectProblems(effects, before, state, undefined).join(" ")).toContain("no expected effect")

    const uncertainState = createColabFixtureState()
    const uncertainBefore = structuredClone(uncertainState)
    const uncertainEffects: SyntheticEffectInput[] = []
    const uncertainContext: SyntheticProviderContext = {
      state: uncertainState,
      account: "ent",
      credentials: { ...COLAB_FIXTURE_CREDENTIALS },
      recordEffect(input) {
        uncertainEffects.push(input)
        throw Object.assign(new Error("uncertain provider outcome"), { name: "SyntheticUncertainError" })
      },
    }
    const failure = await callColabFetch(
      request(`https://us-central1-aiplatform.googleapis.com/v1/${COLAB_FIXTURE_SCHEDULE_PAUSE}:pause`, "POST", "ent", {}),
      uncertainContext,
    ).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).name).toBe("SyntheticUncertainError")
    expect(uncertainEffects).toHaveLength(1)
    expect(effectProblems(uncertainEffects, uncertainBefore, uncertainState, expected)).toEqual([])
  })
})
