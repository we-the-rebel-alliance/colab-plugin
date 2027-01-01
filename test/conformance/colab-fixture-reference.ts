/**
 * The independent public reference module for the Colab synthetic provider fixture.
 *
 * It owns the complete fixture data, validation adapters and callbacks. `colabFixtureReference()` assembles and
 * deeply freezes a fresh complete reference before any fixture factory receives it, so a test can compare the
 * fixture identity fields, callbacks and complete data against an independently frozen reference. Its state holds
 * two independent consumer accounts and one Enterprise account with deterministic fixture resources for the nine
 * action preview/commit pairs; every commit method and the eight read-only raw MCP tools have hand-selected inputs;
 * the nine real mutations have explicit operation, account, target and complete before/after state transitions in
 * `expectedEffects`. The pinned contract v0.8.3 conformance worker is not run here.
 */
import {
  type SyntheticAccountSpec,
  type SyntheticAsk,
  type SyntheticAskDecision,
  type SyntheticEffectInput,
  type SyntheticExpectedEffect,
  type SyntheticFetchRequest,
  type SyntheticFetchResponse,
  type SyntheticMcpCall,
  type SyntheticMcpTool,
  type SyntheticProviderContext,
  type SyntheticProviderFixtureSpec,
} from "@we-the-rebel-alliance/plugin-contract/conformance"
import { OPERATIONS } from "../../src/domain/actions.js"
import { manifest } from "../../src/manifest.js"

const PARENT = "projects/fixture-proj/locations/us-central1"
const REGION_HOST = "us-central1-aiplatform.googleapis.com"

export const COLAB_FIXTURE_CPU = { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" } as const
export const COLAB_FIXTURE_RUNTIME = "oc-fixture-runtime"
export const COLAB_FIXTURE_CLEANUP_RUNTIME = "oc-fixture-cleanup"
export const COLAB_FIXTURE_RUN = "run-fixture-running"
export const COLAB_FIXTURE_SCHEDULE_RESUME = `${PARENT}/schedules/fixture-schedule-resume`
export const COLAB_FIXTURE_SCHEDULE_PAUSE = `${PARENT}/schedules/fixture-schedule-pause`
export const COLAB_FIXTURE_JOB_DELETE = `${PARENT}/notebookExecutionJobs/fixture-job-delete`
export const COLAB_FIXTURE_ENTERPRISE_RUNTIME = `${PARENT}/notebookRuntimes/fixture-runtime`
export const COLAB_FIXTURE_ENTERPRISE_TEMPLATE = `${PARENT}/notebookRuntimeTemplates/fixture-template`
export const COLAB_FIXTURE_EDIT_PATH = "fixture-notebook.ipynb"
export const COLAB_FIXTURE_UPLOAD_PATH = "fixture-upload.txt"
export const COLAB_FIXTURE_UPLOAD_CONTENT = "fixture upload\n"
export const COLAB_FIXTURE_DOWNLOAD_RUNTIME_PATH = "/content/fixture-download.txt"
export const COLAB_FIXTURE_DOWNLOAD_PATH = "fixture-download.txt"
export const COLAB_FIXTURE_DOWNLOAD_CONTENT = "fixture download\n"
export const COLAB_FIXTURE_EDIT_CONTENT = '{\n "cells": [],\n "metadata": {},\n "nbformat": 4,\n "nbformat_minor": 5\n}\n'

export const COLAB_FIXTURE_ACCOUNTS: readonly SyntheticAccountSpec[] = [
  { alias: "work", credential: "synthetic-colab-work", profile: { access: "write" } },
  { alias: "personal", credential: "synthetic-colab-personal", profile: { access: "write" } },
  {
    alias: "ent",
    credential: "synthetic-colab-ent",
    profile: {
      backend: "enterprise",
      access: "write",
      project: "fixture-proj",
      region: "us-central1",
      outputBucket: "gs://fixture-bucket",
      serviceAccount: "fixture-runner@fixture-proj.iam.gserviceaccount.com",
    },
  },
]

const CREDENTIALS: Readonly<Record<string, string>> = Object.fromEntries(
  COLAB_FIXTURE_ACCOUNTS.flatMap((account) => (account.credential === undefined ? [] : [[account.alias, account.credential]])),
)
const ALIASES = COLAB_FIXTURE_ACCOUNTS.map((account) => account.alias)

const schedule = (name: string, displayName: string, state: "ACTIVE" | "PAUSED") => ({
  name,
  displayName,
  cron: "0 3 * * *",
  state,
  maxRunCount: 10,
  startedRunCount: 0,
  maxConcurrentRunCount: 1,
  allowQueueing: false,
  jobRequest: {
    parent: PARENT,
    notebookExecutionJob: {
      executionTimeout: "3600s",
      customEnvironmentSpec: { machineSpec: { machineType: "e2-standard-4" } },
    },
  },
})

const FIXTURE_SCHEDULE_RESUME = schedule(COLAB_FIXTURE_SCHEDULE_RESUME, "Fixture schedule resume", "PAUSED")
const FIXTURE_SCHEDULE_PAUSE = schedule(COLAB_FIXTURE_SCHEDULE_PAUSE, "Fixture schedule pause", "ACTIVE")
const FIXTURE_JOB_DELETE = {
  name: COLAB_FIXTURE_JOB_DELETE,
  displayName: "Fixture job delete",
  jobState: "JOB_STATE_SUCCEEDED",
  createTime: "2026-12-01T00:00:00Z",
  updateTime: "2026-12-01T00:00:10Z",
  gcsOutputUri: "gs://fixture-bucket",
  customEnvironmentSpec: { machineSpec: { machineType: "e2-standard-4" } },
}

/** The mutable fixture state: two independent consumer accounts, one Enterprise account and local workspace mirrors. */
export const createColabFixtureState = (): Record<string, unknown> => ({
  accounts: {
    work: {
      runtimes: {
        [COLAB_FIXTURE_RUNTIME]: {
          spec: COLAB_FIXTURE_CPU,
          state: "ready",
          executions: 0,
          interrupts: 0,
          contents: { [COLAB_FIXTURE_DOWNLOAD_RUNTIME_PATH]: COLAB_FIXTURE_DOWNLOAD_CONTENT },
        },
      },
      runs: {
        [COLAB_FIXTURE_RUN]: { state: "running", runtime: COLAB_FIXTURE_RUNTIME },
      },
    },
    personal: {
      runtimes: {
        [COLAB_FIXTURE_CLEANUP_RUNTIME]: {
          spec: COLAB_FIXTURE_CPU,
          state: "ready",
          executions: 0,
          interrupts: 0,
          contents: {},
        },
      },
      runs: {},
    },
    ent: {
      schedules: {
        [COLAB_FIXTURE_SCHEDULE_RESUME]: structuredClone(FIXTURE_SCHEDULE_RESUME),
        [COLAB_FIXTURE_SCHEDULE_PAUSE]: structuredClone(FIXTURE_SCHEDULE_PAUSE),
      },
      jobs: {
        [COLAB_FIXTURE_JOB_DELETE]: structuredClone(FIXTURE_JOB_DELETE),
      },
      runtimes: {
        [COLAB_FIXTURE_ENTERPRISE_RUNTIME]: {
          name: COLAB_FIXTURE_ENTERPRISE_RUNTIME,
          runtimeState: "RUNNING",
          machineSpec: { machineType: "e2-standard-4" },
          idleShutdownConfig: { idleTimeout: "1800s" },
          eucConfig: { eucDisabled: true },
        },
      },
      templates: {
        [COLAB_FIXTURE_ENTERPRISE_TEMPLATE]: {
          name: COLAB_FIXTURE_ENTERPRISE_TEMPLATE,
          machineSpec: { machineType: "e2-standard-4" },
        },
      },
    },
  },
  workspace: {
    work: {
      notebooks: {},
      uploads: { [COLAB_FIXTURE_UPLOAD_PATH]: COLAB_FIXTURE_UPLOAD_CONTENT },
      downloads: {},
    },
    personal: { notebooks: {}, uploads: {}, downloads: {} },
    ent: { notebooks: {}, uploads: {}, downloads: {} },
  },
})

const inputs: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  plan_write: {
    account: "ent",
    action: "schedule.resume",
    params: { schedule: COLAB_FIXTURE_SCHEDULE_RESUME },
  },
  plan_delete: {
    account: "ent",
    action: "job.delete",
    params: { job: COLAB_FIXTURE_JOB_DELETE },
  },
  plan_edit: {
    account: "work",
    path: COLAB_FIXTURE_EDIT_PATH,
    ops: [{ op: "create", cells: [] }],
  },
  plan_run: {
    account: "work",
    runtime: COLAB_FIXTURE_RUNTIME,
    code: "print('fixture')",
    wait: 10,
  },
  plan_cancel: { account: "work", runId: COLAB_FIXTURE_RUN },
  plan_upload: { account: "work", runtime: COLAB_FIXTURE_RUNTIME, path: COLAB_FIXTURE_UPLOAD_PATH },
  plan_download: {
    account: "work",
    runtime: COLAB_FIXTURE_RUNTIME,
    path: COLAB_FIXTURE_DOWNLOAD_RUNTIME_PATH,
    to: COLAB_FIXTURE_DOWNLOAD_PATH,
  },
  plan_pause: { account: "ent", schedule: COLAB_FIXTURE_SCHEDULE_PAUSE },
  plan_cleanup: { account: "personal" },
  events_list: { source: "runs", since: "2026-11-01T00:00:00.000Z", limit: 1 },
  probe: { source: "runs" },
  accounts_add: { alias: "fixturetemp", profile: { access: "write" } },
  accounts_remove: { alias: "fixturetemp" },
}

const expectedEffects: Readonly<Record<string, SyntheticExpectedEffect>> = {
  write: {
    operation: OPERATIONS.schedulesResume,
    account: "ent",
    target: COLAB_FIXTURE_SCHEDULE_RESUME,
    state: {
      path: ["accounts", "ent", "schedules", COLAB_FIXTURE_SCHEDULE_RESUME, "state"],
      before: "PAUSED",
      after: "ACTIVE",
    },
  },
  delete: {
    operation: OPERATIONS.jobsDelete,
    account: "ent",
    target: COLAB_FIXTURE_JOB_DELETE,
    state: {
      path: ["accounts", "ent", "jobs", COLAB_FIXTURE_JOB_DELETE],
      before: structuredClone(FIXTURE_JOB_DELETE),
    },
  },
  edit: {
    operation: OPERATIONS.localEdit,
    account: "work",
    target: COLAB_FIXTURE_EDIT_PATH,
    state: {
      path: ["workspace", "work", "notebooks", COLAB_FIXTURE_EDIT_PATH],
      after: COLAB_FIXTURE_EDIT_CONTENT,
    },
  },
  run: {
    operation: OPERATIONS.kernelsExecute,
    account: "work",
    target: COLAB_FIXTURE_RUNTIME,
    state: {
      path: ["accounts", "work", "runtimes", COLAB_FIXTURE_RUNTIME, "executions"],
      before: 0,
      after: 1,
    },
  },
  cancel: {
    operation: OPERATIONS.kernelsInterrupt,
    account: "work",
    target: COLAB_FIXTURE_RUNTIME,
    state: {
      path: ["accounts", "work", "runtimes", COLAB_FIXTURE_RUNTIME, "interrupts"],
      before: 0,
      after: 1,
    },
  },
  upload: {
    operation: OPERATIONS.contentsSave,
    account: "work",
    target: COLAB_FIXTURE_DOWNLOAD_RUNTIME_PATH.replace("fixture-download.txt", "fixture-upload.txt"),
    state: {
      path: [
        "accounts",
        "work",
        "runtimes",
        COLAB_FIXTURE_RUNTIME,
        "contents",
        COLAB_FIXTURE_DOWNLOAD_RUNTIME_PATH.replace("fixture-download.txt", "fixture-upload.txt"),
      ],
      after: COLAB_FIXTURE_UPLOAD_CONTENT,
    },
  },
  download: {
    operation: "filesystem.write",
    account: "work",
    target: COLAB_FIXTURE_DOWNLOAD_PATH,
    state: {
      path: ["workspace", "work", "downloads", COLAB_FIXTURE_DOWNLOAD_PATH],
      after: COLAB_FIXTURE_DOWNLOAD_CONTENT,
    },
  },
  pause: {
    operation: OPERATIONS.schedulesPause,
    account: "ent",
    target: COLAB_FIXTURE_SCHEDULE_PAUSE,
    state: {
      path: ["accounts", "ent", "schedules", COLAB_FIXTURE_SCHEDULE_PAUSE, "state"],
      before: "ACTIVE",
      after: "PAUSED",
    },
  },
  cleanup: {
    operation: OPERATIONS.runtimesDelete,
    account: "personal",
    target: COLAB_FIXTURE_CLEANUP_RUNTIME,
    state: {
      path: ["accounts", "personal", "runtimes", COLAB_FIXTURE_CLEANUP_RUNTIME],
      before: structuredClone({
        spec: COLAB_FIXTURE_CPU,
        state: "ready",
        executions: 0,
        interrupts: 0,
        contents: {},
      }),
    },
  },
}

const MCP_TOOL_SCHEMAS: Readonly<Record<string, { readonly required: readonly string[]; readonly optional: readonly string[] }>> = {
  notebook_execution_list_jobs: { required: [], optional: ["parent", "filter", "orderBy", "pageSize", "pageToken"] },
  notebook_execution_get_job: { required: ["name"], optional: [] },
  list_notebook_execution_schedules: { required: [], optional: ["parent", "filter", "pageSize", "pageToken"] },
  get_notebook_execution_schedule: { required: ["name"], optional: [] },
  get_operation: { required: ["name"], optional: [] },
  colab_enterprise_list_notebook_runtime_templates: { required: [], optional: ["parent", "pageSize", "pageToken"] },
  colab_enterprise_list_notebook_runtimes: { required: [], optional: ["parent", "pageSize", "pageToken"] },
  colab_enterprise_get_notebook_runtime: { required: ["name"], optional: [] },
}

const MCP_ARGUMENTS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  notebook_execution_list_jobs: { parent: PARENT },
  notebook_execution_get_job: { name: COLAB_FIXTURE_JOB_DELETE },
  list_notebook_execution_schedules: { parent: PARENT },
  get_notebook_execution_schedule: { name: COLAB_FIXTURE_SCHEDULE_PAUSE },
  get_operation: { name: "operations/fixture-operation" },
  colab_enterprise_list_notebook_runtime_templates: { parent: PARENT },
  colab_enterprise_list_notebook_runtimes: { parent: PARENT },
  colab_enterprise_get_notebook_runtime: { name: COLAB_FIXTURE_ENTERPRISE_RUNTIME },
}

export const COLAB_MCP_TOOLS: readonly SyntheticMcpTool[] = Object.keys(manifest.methods)
  .filter((method) => method.startsWith("mcp:"))
  .map((method) => {
    const name = method.slice("mcp:".length)
    return { name, mutating: false, arguments: structuredClone(MCP_ARGUMENTS[name] ?? {}) }
  })

const isPlain = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const fail = (what: string): never => {
  throw new Error(`INPUT_INVALID: ${what}. Next step: send the exact synthetic fixture request.`)
}

const expectKeys = (value: unknown, required: readonly string[], optional: readonly string[], where: string): Record<string, unknown> => {
  if (!isPlain(value)) return fail(`${where} must be an object`)
  const allowed = new Set([...required, ...optional])
  for (const key of Object.keys(value)) if (!allowed.has(key)) fail(`${where} carries unknown field ${key}`)
  for (const key of required) if (!Object.hasOwn(value, key)) fail(`${where} is missing ${key}`)
  return value
}

const expectString = (value: unknown, where: string): string => {
  if (typeof value !== "string" || value.trim() === "") return fail(`${where} must be a non-empty string`)
  return value
}

const expectEnumString = (value: unknown, allowed: readonly string[], where: string): string => {
  if (typeof value !== "string" || !allowed.includes(value)) return fail(`${where} must be one of ${allowed.join(", ")}`)
  return value
}

const expectInteger = (value: unknown, where: string): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) return fail(`${where} must be a positive integer`)
  return value
}

const queryOf = (url: URL, required: readonly string[], optional: readonly string[], where: string): Record<string, string> => {
  const found: Record<string, string> = {}
  for (const [key, value] of url.searchParams) {
    if (![...required, ...optional].includes(key)) fail(`${where} carries unknown query parameter ${key}`)
    if (Object.hasOwn(found, key)) fail(`${where} repeats query parameter ${key}`)
    found[key] = value
  }
  for (const key of required) if (!Object.hasOwn(found, key) || found[key] === "") fail(`${where} is missing query parameter ${key}`)
  return found
}

const jsonBody = (request: SyntheticFetchRequest, required: readonly string[], optional: readonly string[], where: string): Record<string, unknown> => {
  if (typeof request.body === "string" && request.body.trim() === "") fail(`${where} needs a JSON body`)
  const parsed = request.json ?? (typeof request.body === "string" ? JSON.parse(request.body) : undefined)
  return expectKeys(parsed, required, optional, where)
}

const emptyBody = (request: SyntheticFetchRequest, where: string): void => {
  if (typeof request.body === "string" && request.body.trim() !== "") fail(`${where} takes no body`)
  if (request.json !== undefined && !(isPlain(request.json) && Object.keys(request.json).length === 0)) fail(`${where} takes no body`)
}

const emptyQuery = (url: URL, where: string): void => {
  for (const [key] of url.searchParams) fail(`${where} carries unknown query parameter ${key}`)
}

const accountOf = (request: SyntheticFetchRequest, context: SyntheticProviderContext): string => {
  const requestAccount = request.account
  const activeAccount = context.account
  if (requestAccount !== undefined && !ALIASES.includes(requestAccount)) return fail(`request names unknown alias ${requestAccount}`)
  if (activeAccount !== undefined && !ALIASES.includes(activeAccount)) return fail(`active alias ${activeAccount} is unknown`)
  if (requestAccount !== undefined && activeAccount !== undefined && requestAccount !== activeAccount) {
    return fail(`request alias ${requestAccount} does not match active alias ${activeAccount}`)
  }
  const account = requestAccount ?? activeAccount
  if (account === undefined) return fail("request names no account")
  const expected = CREDENTIALS[account]
  const header = Object.entries(request.headers).find(([key]) => key.toLowerCase() === "authorization")?.[1]
  if (expected === undefined || header !== `Bearer ${expected}`) return fail(`request carries the wrong synthetic bearer token for ${account}`)
  return account
}

const accountState = (state: Record<string, unknown>, account: string): Record<string, unknown> => {
  const accounts = state["accounts"]
  if (!isPlain(accounts)) return fail("fixture state has no accounts")
  const entry = accounts[account]
  if (!isPlain(entry)) return fail(`fixture state has no account ${account}`)
  return entry
}

const readField = (owner: Record<string, unknown>, field: string): Readonly<Record<string, unknown>> => {
  const value = owner[field]
  return isPlain(value) ? value : {}
}

const mutableField = (owner: Record<string, unknown>, field: string): Record<string, unknown> => {
  const value = owner[field]
  if (!isPlain(value)) {
    const created: Record<string, unknown> = {}
    owner[field] = created
    return created
  }
  return value
}

const expectRuntimeSpec = (value: unknown, where: string): Record<string, unknown> => {
  const spec = expectKeys(value, ["variant", "shape", "accelerator"], [], where)
  return {
    variant: expectEnumString(spec["variant"], ["VARIANT_CPU", "VARIANT_GPU", "VARIANT_TPU"], `${where}.variant`),
    shape: expectEnumString(spec["shape"], ["SHAPE_STANDARD", "SHAPE_HIGHMEM"], `${where}.shape`),
    accelerator: expectEnumString(spec["accelerator"], ["NONE", "T4", "L4"], `${where}.accelerator`),
  }
}

const errorResponse = (status: number, code: string, message: string): SyntheticFetchResponse => ({
  status,
  headers: { "content-type": "application/json" },
  body: { error: { code: status, message, status: code } },
})

const authResponse = (status: number, body: unknown, headers?: Record<string, string>): SyntheticFetchResponse => ({
  status,
  headers: { "content-type": "application/json", ...(headers ?? {}) },
  body,
})

const rawSchedule = (entry: Readonly<Record<string, unknown>>): Record<string, unknown> => {
  const { jobRequest, ...rest } = entry
  return { ...rest, ...(jobRequest === undefined ? {} : { createNotebookExecutionJobRequest: jobRequest }) }
}

const effect = (context: SyntheticProviderContext, input: SyntheticEffectInput): void => {
  context.recordEffect(input)
}

/**
 * The actual fixture fetch transport. It validates the complete request before any dispatch and mutates fixture state
 * from the caller's own values. Every mutation records one exact effect derived from the request and destination.
 */
export async function callColabFetch(request: SyntheticFetchRequest, context: SyntheticProviderContext): Promise<SyntheticFetchResponse> {
  if (!isPlain(request)) return fail("request must be an object")
  for (const key of Object.keys(request)) {
    if (!["url", "method", "headers", "body", "json", "account"].includes(key)) fail(`request carries unknown field ${key}`)
  }
  const url = new URL(expectString(request.url, "request.url"))
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "") {
    fail("request URL must be an https URL without credentials or a custom port")
  }
  const method = expectString(request.method, "request.method").toUpperCase()
  if (!["GET", "POST", "PATCH", "DELETE"].includes(method)) return fail(`unsupported request method ${method}`)
  const headers = isPlain(request.headers) ? request.headers : fail("request.headers must be an object")
  if (!isPlain(request)) return fail("request must be an object")
  const normalizedRequest: SyntheticFetchRequest = { ...request, headers: headers as Readonly<Record<string, string>>, method }
  const account = accountOf(normalizedRequest, context)
  const state = context.state

  if (url.hostname === "colaboratory.googleapis.com") {
    const owned = accountState(state, account)
    if (method === "GET" && url.pathname === "/v1beta/runtimespecs") {
      emptyQuery(url, "runtimespecs list")
      return authResponse(200, {
        runtimeSpecs: [
          { key: COLAB_FIXTURE_CPU, eligible: true },
          { key: { variant: "VARIANT_GPU", shape: "SHAPE_STANDARD", accelerator: "T4" }, eligible: true },
        ],
      })
    }
    if (method === "GET" && url.pathname === "/v1beta/subscription") {
      emptyQuery(url, "subscription")
      return authResponse(200, { tier: "SUBSCRIPTION_TIER_FREE" })
    }
    if (method === "GET" && url.pathname === "/v1beta/runtimes") {
      emptyQuery(url, "runtimes list")
      const runtimes = readField(owned, "runtimes")
      return authResponse(200, {
        runtimes: Object.entries(runtimes).flatMap(([id, value]) =>
          isPlain(value) ? [{ name: `runtimes/${id}`, runtimeSpec: value["spec"], version: "fixture-runtime-v1" }] : [],
        ),
      })
    }
    if (url.pathname === "/v1beta/runtimes" && method === "POST") {
      const query = queryOf(url, ["runtimeId", "requestId"], [], "runtime create")
      const body = jsonBody(request, ["runtimeSpec"], [], "runtime create")
      const spec = expectRuntimeSpec(body["runtimeSpec"], "runtime create.runtimeSpec")
      const runtimeId = expectString(query["runtimeId"], "runtime create.runtimeId")
      const runtimes = mutableField(owned, "runtimes")
      if (runtimes[runtimeId] === undefined) {
        runtimes[runtimeId] = { spec: structuredClone(spec), state: "ready", executions: 0, interrupts: 0, contents: {} }
        effect(context, { operation: OPERATIONS.runtimesCreate, account, target: runtimeId, detail: { requestId: query["requestId"] } })
      }
      return authResponse(200, {
        name: "operations/fixture-runtime-create",
        done: true,
        response: { name: `runtimes/${runtimeId}`, runtimeSpec: spec },
      })
    }
    const runtimeMatch = /^\/v1beta\/runtimes\/([^/]+)$/.exec(url.pathname)
    if (runtimeMatch !== null) {
      const runtimeId = decodeURIComponent(runtimeMatch[1]!)
      const runtimes = readField(owned, "runtimes")
      if (method === "GET") {
        emptyQuery(url, "runtime get")
        const entry = runtimes[runtimeId]
        if (!isPlain(entry)) return errorResponse(404, "NOT_FOUND", "The fixture runtime does not exist.")
        return authResponse(200, {
          name: `runtimes/${runtimeId}`,
          runtimeSpec: entry["spec"],
          version: "fixture-runtime-v1",
          connectionInfo: {
            url: "https://fixture.colab.dev/",
            token: "example-synthetic-runtime",
            expireTime: "2099-01-01T00:00:00Z",
          },
        })
      }
      if (method === "DELETE") {
        emptyQuery(url, "runtime delete")
        emptyBody(request, "runtime delete")
        if (runtimes[runtimeId] === undefined) return errorResponse(404, "NOT_FOUND", "The fixture runtime does not exist.")
        delete mutableField(owned, "runtimes")[runtimeId]
        effect(context, { operation: OPERATIONS.runtimesDelete, account, target: runtimeId })
        return authResponse(200, {})
      }
    }
    const operationWait = /^\/(?:v1\/operations|v1beta\/operations)\/([^/:]+)(?::wait)?$/.exec(url.pathname)
    if (method === "GET" && operationWait !== null) {
      if (url.pathname.endsWith(":wait")) queryOf(url, ["timeout"], [], "operation wait")
      else emptyQuery(url, "operation get")
      return authResponse(200, { name: `operations/${operationWait[1]!}`, done: true })
    }
    return fail(`unknown Colab API request ${method} ${url.pathname}`)
  }

  if (url.hostname === REGION_HOST) {
    const owned = accountState(state, account)
    const profile = COLAB_FIXTURE_ACCOUNTS.find((entry) => entry.alias === account)?.profile ?? {}
    if (profile["backend"] !== "enterprise") return fail(`alias ${account} has no Enterprise endpoint`)
    const region = String(profile["region"] ?? "")
    const project = String(profile["project"] ?? "")
    const parent = `projects/${project}/locations/${region}`
    if (url.hostname !== `${region}-aiplatform.googleapis.com`) return fail(`host ${url.hostname} is not the fixture Enterprise region host`)
    if (!url.pathname.startsWith(`/v1/${parent}/`)) return fail(`request path ${url.pathname} is outside the fixture Enterprise parent`)
    const rest = url.pathname.slice(`/v1/${parent}/`.length)
    const readSchedules = readField(owned, "schedules")
    const readJobs = readField(owned, "jobs")
    const schedules = () => mutableField(owned, "schedules")
    const jobs = () => mutableField(owned, "jobs")
    const readSchedulesFor = (fullName: string): Record<string, unknown> | undefined => {
      const entry = readSchedules[fullName]
      return isPlain(entry) ? entry : undefined
    }
    const readJobsFor = (fullName: string): Record<string, unknown> | undefined => {
      const entry = readJobs[fullName]
      return isPlain(entry) ? entry : undefined
    }
    const scheduleMatch = /^schedules\/([^/:]+)(?::(pause|resume))?$/.exec(rest)
    if (scheduleMatch !== null) {
      const id = scheduleMatch[1]!
      const fullName = `${parent}/schedules/${id}`
      const action = scheduleMatch[2]
      if (action === undefined && method === "GET") {
        emptyQuery(url, "schedule get")
        const entry = readSchedulesFor(fullName)
        if (entry === undefined) return errorResponse(404, "NOT_FOUND", "The fixture schedule does not exist.")
        return authResponse(200, rawSchedule(entry))
      }
      if (action === undefined && method === "PATCH") {
        const query = queryOf(url, ["updateMask"], [], "schedule update")
        const body = jsonBody(request, [], ["cron", "maxRunCount", "endTime", "displayName"], "schedule update")
        const entry = readSchedulesFor(fullName)
        if (entry === undefined) return errorResponse(404, "NOT_FOUND", "The fixture schedule does not exist.")
        const updated = structuredClone(entry)
        for (const [key, value] of Object.entries(body)) updated[key] = value
        schedules()[fullName] = updated
        effect(context, { operation: OPERATIONS.schedulesPatch, account, target: fullName, detail: { updateMask: query["updateMask"] } })
        return authResponse(200, rawSchedule(updated))
      }
      if (action === undefined && method === "DELETE") {
        emptyQuery(url, "schedule delete")
        emptyBody(request, "schedule delete")
        const entry = readSchedulesFor(fullName)
        if (entry === undefined) return errorResponse(404, "NOT_FOUND", "The fixture schedule does not exist.")
        delete schedules()[fullName]
        effect(context, { operation: OPERATIONS.schedulesDelete, account, target: fullName })
        return authResponse(200, {})
      }
      if (method === "POST" && (action === "pause" || action === "resume")) {
        emptyQuery(url, `${action} schedule`)
        const body = jsonBody(request, [], [], `${action} schedule`)
        if (Object.keys(body).length > 0) return fail(`${action} schedule takes an empty JSON object`)
        const entry = readSchedulesFor(fullName)
        if (entry === undefined) return errorResponse(404, "NOT_FOUND", "The fixture schedule does not exist.")
        const from = entry["state"]
        const to = action === "pause" ? "PAUSED" : "ACTIVE"
        if (action === "resume" && from !== "PAUSED") return errorResponse(400, "FAILED_PRECONDITION", "Only a paused schedule can resume.")
        if (action === "pause" && from !== "ACTIVE") return errorResponse(400, "FAILED_PRECONDITION", "Only an active schedule can pause.")
        schedules()[fullName] = { ...entry, state: to }
        effect(context, {
          operation: action === "pause" ? OPERATIONS.schedulesPause : OPERATIONS.schedulesResume,
          account,
          target: fullName,
          detail: { scheduleName: fullName, from, to },
        })
        return authResponse(200, {})
      }
    }
    const jobMatch = /^notebookExecutionJobs\/([^/:]+)$/.exec(rest)
    if (jobMatch !== null) {
      const fullName = `${parent}/notebookExecutionJobs/${jobMatch[1]!}`
      if (method === "GET") {
        emptyQuery(url, "job get")
        const entry = readJobsFor(fullName)
        if (entry === undefined) return errorResponse(404, "NOT_FOUND", "The fixture job does not exist.")
        return authResponse(200, entry)
      }
      if (method === "DELETE") {
        emptyQuery(url, "job delete")
        emptyBody(request, "job delete")
        const entry = readJobsFor(fullName)
        if (entry === undefined) return errorResponse(404, "NOT_FOUND", "The fixture job does not exist.")
        delete jobs()[fullName]
        effect(context, { operation: OPERATIONS.jobsDelete, account, target: fullName })
        return authResponse(200, {})
      }
    }
    if (rest === "notebookExecutionJobs" && method === "GET") {
      const query = queryOf(url, [], ["pageSize", "filter", "orderBy", "pageToken"], "job list")
      if (query["pageSize"] !== undefined) expectInteger(Number(query["pageSize"]), "job list.pageSize")
      return authResponse(200, { notebookExecutionJobs: Object.values(readJobs) })
    }
    if (rest === "notebookExecutionJobs" && method === "POST") {
      const query = queryOf(url, ["notebookExecutionJobId"], [], "job create")
      const body = jsonBody(
        request,
        [],
        ["displayName", "customEnvironmentSpec", "notebookRuntimeTemplateResourceName", "directNotebookSource", "gcsNotebookSource", "gcsOutputUri", "executionTimeout", "serviceAccount", "executionUser", "labels"],
        "job create",
      )
      const id = expectString(query["notebookExecutionJobId"], "job create.notebookExecutionJobId")
      const fullName = `${parent}/notebookExecutionJobs/${id}`
      const job = {
        ...structuredClone(body),
        name: fullName,
        jobState: "JOB_STATE_PENDING",
        createTime: "2026-12-01T00:00:00Z",
        updateTime: "2026-12-01T00:00:00Z",
      }
      jobs()[fullName] = job
      effect(context, { operation: OPERATIONS.jobsCreate, account, target: fullName, detail: { jobId: id } })
      return authResponse(200, { name: "operations/fixture-job-create", done: true, response: job })
    }
    if (/^notebookExecutionJobs\/[^/]+\/operations$/.test(rest) && method === "GET") {
      queryOf(url, [], ["pageSize"], "job operations list")
      return authResponse(200, { operations: [] })
    }
    if (method === "POST" && /^operations\/[^/:]+:cancel$/.test(rest)) {
      emptyQuery(url, "operation cancel")
      const body = jsonBody(request, [], [], "operation cancel")
      if (Object.keys(body).length > 0) return fail("operation cancel takes an empty JSON object")
      effect(context, { operation: OPERATIONS.jobOperationsCancel, account, target: rest.replace(/:cancel$/, "") })
      return authResponse(200, {})
    }
    if (rest === "schedules" && method === "GET") {
      queryOf(url, [], ["pageSize", "filter", "pageToken"], "schedule list")
      return authResponse(200, { schedules: Object.values(readSchedules).map((entry) => rawSchedule(entry as Record<string, unknown>)) })
    }
    if (rest === "schedules" && method === "POST") {
      const body = jsonBody(request, ["displayName", "cron"], ["createNotebookExecutionJobRequest", "maxRunCount", "startedRunCount", "maxConcurrentRunCount", "allowQueueing"], "schedule create")
      const id = `fixture-schedule-${Object.keys(schedules()).length + 1}`
      const fullName = `${parent}/schedules/${id}`
      const { createNotebookExecutionJobRequest, ...restBody } = body
      const entry = { ...structuredClone(restBody), name: fullName, state: "ACTIVE", ...(createNotebookExecutionJobRequest === undefined ? {} : { jobRequest: createNotebookExecutionJobRequest }) }
      schedules()[fullName] = entry
      effect(context, { operation: OPERATIONS.schedulesCreate, account, target: fullName })
      return authResponse(200, rawSchedule(entry))
    }
    if (rest === "notebookRuntimeTemplates" && method === "GET") {
      queryOf(url, [], ["pageSize", "pageToken"], "template list")
      return authResponse(200, { notebookRuntimeTemplates: Object.values(readField(owned, "templates")) })
    }
    if (rest === "notebookRuntimes" && method === "GET") {
      queryOf(url, [], ["pageSize", "pageToken"], "runtime list")
      return authResponse(200, { notebookRuntimes: Object.values(readField(owned, "runtimes")) })
    }
    return fail(`unknown Vertex AI request ${method} ${url.pathname}`)
  }

  return fail(`foreign host ${url.hostname} is not part of the Colab fixture`)
}

/**
 * The controlled mock MCP backend: all eight declared raw tools are reads. Each call validates the alias-bound server,
 * the active account and the tool's closed argument list, reads fixture state and records no effect or state change.
 */
export async function callColabMcp(call: SyntheticMcpCall, context: SyntheticProviderContext): Promise<unknown> {
  if (!isPlain(call)) return fail("MCP call must be an object")
  const callAccount = call.account
  const activeAccount = context.account
  if (callAccount !== undefined && !ALIASES.includes(callAccount)) return fail(`MCP call names unknown alias ${callAccount}`)
  if (activeAccount !== undefined && !ALIASES.includes(activeAccount)) return fail(`active alias ${activeAccount} is unknown`)
  if (callAccount !== undefined && activeAccount !== undefined && callAccount !== activeAccount) {
    return fail(`MCP call alias ${callAccount} does not match active alias ${activeAccount}`)
  }
  const account = callAccount ?? activeAccount
  if (account === undefined) return fail("MCP call names no account")
  const expectedServer = account === "default" ? "colab" : `colab-${account}`
  if (call.server !== expectedServer) return fail(`MCP server ${String(call.server)} does not match alias ${account} (${expectedServer})`)
  const tool = expectString(call.tool, "MCP call.tool")
  const schema = MCP_TOOL_SCHEMAS[tool]
  if (schema === undefined) return fail(`unknown or mutating fixture MCP tool ${tool}`)
  const args = expectKeys(call.arguments, schema.required, schema.optional, `MCP ${tool} arguments`)
  for (const key of ["parent", "name", "filter", "orderBy", "pageToken"]) {
    if (args[key] !== undefined) expectString(args[key], `MCP ${tool}.${key}`)
  }
  if (args["pageSize"] !== undefined) expectInteger(args["pageSize"], `MCP ${tool}.pageSize`)
  if (args["parent"] !== undefined && args["parent"] !== PARENT) return fail(`MCP ${tool}.parent must name the fixture Enterprise parent ${PARENT}`)
  const nameArg = typeof args["name"] === "string" ? args["name"] : undefined
  const requireNamePrefix = (prefix: string, what: string): void => {
    if (nameArg === undefined || !nameArg.startsWith(`${prefix}/`)) fail(`MCP ${tool}.name must name a fixture ${what}`)
  }
  const state = context.state
  const owned = accountState(state, account)
  const readJobs = readField(owned, "jobs")
  const readSchedules = readField(owned, "schedules")
  const readTemplates = readField(owned, "templates")
  const readRuntimes = readField(owned, "runtimes")
  switch (tool) {
    case "notebook_execution_list_jobs":
      return { jobs: structuredClone(Object.values(readJobs)) }
    case "notebook_execution_get_job": {
      requireNamePrefix(`${PARENT}/notebookExecutionJobs`, "job")
      const entry = readJobs[nameArg!]
      return { job: isPlain(entry) ? structuredClone(entry) : null }
    }
    case "list_notebook_execution_schedules":
      return { schedules: structuredClone(Object.values(readSchedules)).map((entry) => rawSchedule(entry as Record<string, unknown>)) }
    case "get_notebook_execution_schedule": {
      requireNamePrefix(`${PARENT}/schedules`, "schedule")
      const entry = readSchedules[nameArg!]
      return { schedule: isPlain(entry) ? structuredClone(rawSchedule(entry)) : null }
    }
    case "get_operation": {
      const known = nameArg === "operations/fixture-operation" || nameArg === `${PARENT}/operations/fixture-operation`
      if (!known) return fail(`get_operation.name must name the fixture operation operations/fixture-operation`)
      return { operation: { name: nameArg!, done: true } }
    }
    case "colab_enterprise_list_notebook_runtime_templates":
      return { templates: structuredClone(Object.values(readTemplates)) }
    case "colab_enterprise_list_notebook_runtimes":
      return { runtimes: structuredClone(Object.values(readRuntimes)) }
    case "colab_enterprise_get_notebook_runtime": {
      requireNamePrefix(`${PARENT}/notebookRuntimes`, "runtime")
      const entry = readRuntimes[nameArg!]
      return { runtime: isPlain(entry) ? structuredClone(entry) : null }
    }
    default:
      return fail(`unknown fixture MCP tool ${tool}`)
  }
}

/** Deterministic fake person answer for conformance permission asks. */
export function colabAnswerAsk(ask: SyntheticAsk): SyntheticAskDecision {
  return ask.probe === "refusal" ? "deny" : "approve"
}


/** Deeply freeze one complete reference graph, including nested maps, arrays and `mcp.tools`. */
export function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child)
    Object.freeze(value)
  }
  return value
}

/** Assemble and deeply freeze one complete fixture specification before any factory invocation. */
export function colabFixtureReference(): SyntheticProviderFixtureSpec {
  return deepFreeze<SyntheticProviderFixtureSpec>({
    plugin: "colab",
    accounts: structuredClone(COLAB_FIXTURE_ACCOUNTS),
    state: createColabFixtureState(),
    inputs: structuredClone(inputs),
    expectedEffects: structuredClone(expectedEffects),
    fetch: callColabFetch,
    answerAsk: colabAnswerAsk,
    mcp: {
      tools: structuredClone(COLAB_MCP_TOOLS),
      call: callColabMcp,
    },
  })
}

export const COLAB_FIXTURE_INPUTS = inputs
export const COLAB_FIXTURE_EXPECTED_EFFECTS = expectedEffects
export const COLAB_FIXTURE_ALIASES = ALIASES
export const COLAB_FIXTURE_CREDENTIALS = CREDENTIALS
export const COLAB_FIXTURE_RAW_OPTIONS = (access = "all"): Record<string, unknown> => ({
  access,
  accounts: Object.fromEntries(COLAB_FIXTURE_ACCOUNTS.map((account) => [account.alias, structuredClone(account.profile ?? {})])),
})
