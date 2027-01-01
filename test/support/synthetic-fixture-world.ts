/**
 * A durable, offline world for the Colab synthetic fixture tests.
 *
 * The provider ports read and mutate the fixture state directly, persist it to a JSON file for restart replay and record
 * one effect from the actual provider operation, account, argument and destination. The ledger is the plugin's real
 * FileLedger and the plan journal is the contract register's real execution journal. Tests drive the real handler
 * table, accounts controller and register doors over this world; no Google API, real credential, sign-in or runtime is
 * involved.
 */
import { createHash, randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { DynamicAccountAddInput, DynamicAccountAddOutput, DynamicAccountRemoveInput, DynamicAccountRemoveOutput } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { register, type MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import { accountsFor, registerColabAccounts, type AccountListEntry, type ColabAccounts } from "../../src/accounts.js"
import { ColabError } from "../../src/domain/errors.js"
import { OPERATIONS } from "../../src/domain/actions.js"
import { createHandlers } from "../../src/handlers/index.js"
import { manifest, version } from "../../src/manifest.js"
import { loadOptions, type Options, type ResolvedAccount } from "../../src/options.js"
import { createRelease } from "../../src/provider/cost/release.js"
import { createRunEvents } from "../../src/provider/events.js"
import type {
  ColabApi,
  ColabRuntime,
  ContentEntry,
  ExecuteOptions,
  IopubMessage,
  KernelInfo,
  KernelSession,
  Ledger,
  RuntimeProtocol,
  RuntimeRecord,
  RuntimeSpecKey,
  SessionInfo,
  SubscriptionTier,
  VertexApi,
  EnterpriseJob,
  EnterpriseRuntime,
  EnterpriseSchedule,
} from "../../src/provider/ports.js"
import { FileLedger } from "../../src/provider/ledger/store.js"
import type { Deps, PortEnv } from "../../src/provider/index.js"
import {
  CLEAN_CALIBRATION,
  FakeAgentOnlyCheck,
  FakeAuth,
  FakeBudget,
  FakeClock,
  FakeDrive,
  FakeDriveSync,
  FakeEnterpriseRuns,
  FakeGcs,
  FakeNotebookStore,
  FakePrices,
} from "../fakes/index.js"
import { silentAccountEvents } from "./account-events.js"
import { DeclaredFailure, type HarnessAsk } from "./register-harness.js"
import {
  COLAB_FIXTURE_ACCOUNTS,
  COLAB_FIXTURE_CLEANUP_RUNTIME,
  COLAB_FIXTURE_CPU,
  COLAB_FIXTURE_RUNTIME,
  COLAB_FIXTURE_RUN,
  createColabFixtureState,
} from "../conformance/synthetic-fixture.js"

export interface FixtureEffect {
  operation: string
  account: string
  target: string
  detail?: Readonly<Record<string, unknown>> | undefined
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const clone = <T>(value: T): T => structuredClone(value)

const snapshotData = (value: unknown): unknown => {
  if (typeof value === "function") return `[function:${value.name || "anonymous"}]`
  if (Array.isArray(value)) return value.map(snapshotData)
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, snapshotData(item)]))
  return value
}

export function fixtureAccountsOption(): Readonly<Record<string, Readonly<Record<string, unknown>>>> {
  return Object.fromEntries(
    COLAB_FIXTURE_ACCOUNTS.map((account) => [account.alias, structuredClone(account.profile ?? {})]),
  )
}

export function fixtureRawOptions(access = "all"): Record<string, unknown> {
  return { access, accounts: fixtureAccountsOption() }
}

function saveJson(path: string, value: unknown): void {
  const temp = `${path}.${randomBytes(6).toString("hex")}.tmp`
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`)
  renameSync(temp, path)
}

export interface FixtureWorld {
  readonly root: string
  readonly directory: string
  readonly stateFile: string
  readonly executionPath: string
  readonly rawOptions: Record<string, unknown>
  readonly options: Options
  readonly ledger: Ledger
  readonly auth: FakeAuth
  readonly deps: Deps
  state: Record<string, unknown>
  readonly effects: FixtureEffect[]
  readonly attempts: FixtureEffect[]
  armUncertain(operation: string, match?: { readonly account?: string; readonly target?: string }): void
  snapshot(): Record<string, unknown>
  save(): void
  close(): void
}

/** Open or reopen the durable synthetic provider world at `root`. */
export function openFixtureWorld(input: {
  readonly root: string
  readonly access?: "all" | "ask-changes" | "read-only"
  readonly onAttempt?: (attempt: FixtureEffect) => void
}): FixtureWorld {
  const root = input.root
  const directory = join(root, "project")
  mkdirSync(directory, { recursive: true })
  const stateFile = join(root, "fixture-state.json")
  const executionPath = join(root, "execution.sqlite")
  const state = existsSync(stateFile) ? (JSON.parse(readFileSync(stateFile, "utf8")) as Record<string, unknown>) : createColabFixtureState()
  const rawOptions = fixtureRawOptions(input.access ?? "all")
  const options = loadOptions(rawOptions)
  const clock = new FakeClock(new Date("2026-12-01T09:00:00.000Z"))
  const auth = new FakeAuth()
  for (const account of COLAB_FIXTURE_ACCOUNTS) {
    const profile = account.profile ?? {}
    const enterprise = profile["backend"] === "enterprise"
    auth.grants.set(
      account.alias,
      enterprise
        ? ["https://www.googleapis.com/auth/cloud-platform"]
        : ["https://www.googleapis.com/auth/colaboratory", "https://www.googleapis.com/auth/drive.file"],
    )
    auth.emails.set(account.alias, `${account.alias}@example.test`)
  }
  const ledger = new FileLedger(join(root, "ledger"), { ledgerDays: 90, clock })
  const check = new FakeAgentOnlyCheck()
  const effects: FixtureEffect[] = []
  const attempts: FixtureEffect[] = []

  const persist = (): void => {
    saveJson(stateFile, state)
  }
  if (!existsSync(stateFile)) persist()

  const accountsState = (account: string): Record<string, unknown> => {
    const accounts = state["accounts"]
    if (!isRecord(accounts)) throw new ColabError("UNAVAILABLE", "Fixture state has no accounts.")
    const owned = accounts[account]
    if (!isRecord(owned)) throw new ColabError("ACCOUNT_UNKNOWN", `Fixture state has no account ${account}.`)
    return owned
  }
  const readCollection = (owner: Record<string, unknown>, field: string): Readonly<Record<string, unknown>> => {
    const current = owner[field]
    return isRecord(current) ? current : {}
  }
  const collection = (owner: Record<string, unknown>, field: string): Record<string, unknown> => {
    const current = owner[field]
    if (isRecord(current)) return current
    const created: Record<string, unknown> = {}
    owner[field] = created
    return created
  }
  let armed: { readonly operation: string; readonly account?: string | undefined; readonly target?: string | undefined } | undefined
  const attempt = (effect: FixtureEffect): FixtureEffect => {
    attempts.push(effect)
    input.onAttempt?.(effect)
    return effect
  }
  const finish = (effect: FixtureEffect, mutate: () => void): void => {
    mutate()
    persist()
    effects.push(effect)
    if (
      armed !== undefined &&
      armed.operation === effect.operation &&
      (armed.account === undefined || armed.account === effect.account) &&
      (armed.target === undefined || armed.target === effect.target)
    ) {
      armed = undefined
      throw new ColabError("UNAVAILABLE", "Synthetic uncertain provider outcome after the effect reached the provider.", {
        next: "Check fixture state before retrying; the plugin must not retry automatically.",
      })
    }
  }
  const apply = (effect: FixtureEffect, mutate: () => void): void => {
    attempt(effect)
    finish(effect, mutate)
  }
  const runtimeEntry = (account: string, runtimeId: string): Record<string, unknown> => {
    const entry = readCollection(accountsState(account), "runtimes")[runtimeId]
    if (!isRecord(entry)) throw new ColabError("RUNTIME_NOT_OURS", `Fixture runtime ${runtimeId} is not present on ${account}.`)
    return entry
  }

  const colab: ColabApi = {
    async listRuntimeSpecs(account: string, _signal: AbortSignal) {
      attempt({ operation: OPERATIONS.runtimeSpecsList, account, target: "runtimespecs" })
      return [
        { key: COLAB_FIXTURE_CPU, eligible: true },
        { key: { variant: "VARIANT_GPU", shape: "SHAPE_STANDARD", accelerator: "T4" } as const, eligible: true },
      ]
    },
    async getSubscription(account: string, _signal: AbortSignal): Promise<SubscriptionTier> {
      attempt({ operation: OPERATIONS.subscriptionGet, account, target: "subscription" })
      return "SUBSCRIPTION_TIER_FREE"
    },
    async listRuntimes(account: string, _signal: AbortSignal): Promise<readonly ColabRuntime[]> {
      attempt({ operation: OPERATIONS.runtimesList, account, target: "runtimes" })
      const runtimes = readCollection(accountsState(account), "runtimes")
      return Object.entries(runtimes).flatMap(([id, value]) =>
        isRecord(value) ? [{ name: `runtimes/${id}`, spec: value["spec"] as RuntimeSpecKey, version: "fixture-runtime-v1" }] : [],
      )
    },
    async getRuntime(account: string, runtimeId: string, _signal: AbortSignal) {
      attempt({ operation: OPERATIONS.runtimesGet, account, target: runtimeId, detail: { runtimeId } })
      const entry = readCollection(accountsState(account), "runtimes")[runtimeId]
      if (!isRecord(entry)) return undefined
      return {
        runtime: { name: `runtimes/${runtimeId}`, spec: entry["spec"] as RuntimeSpecKey, version: "fixture-runtime-v1" },
        connection: {
          url: "https://fixture.colab.dev/",
          token: "example-synthetic-runtime",
          expireTime: "2099-01-01T00:00:00Z",
        },
      }
    },
    async createRuntime(account: string, input: { readonly runtimeId: string; readonly spec: RuntimeSpecKey; readonly requestId: string; readonly waitMs: number }, _signal: AbortSignal) {
      const target = input.runtimeId
      const detail = { runtimeId: input.runtimeId, requestId: input.requestId, spec: clone(input.spec) }
      const effect = { operation: OPERATIONS.runtimesCreate, account, target, detail }
      attempt(effect)
      finish(effect, () => {
        collection(accountsState(account), "runtimes")[input.runtimeId] = {
          spec: clone(input.spec),
          state: "ready",
          executions: 0,
          interrupts: 0,
          contents: {},
        }
      })
      return {
        done: true,
        runtime: { name: `runtimes/${input.runtimeId}`, spec: clone(input.spec) },
        operation: "operations/fixture-runtime-create",
      }
    },
    async deleteRuntime(account: string, runtimeId: string, _signal: AbortSignal) {
      const effect = { operation: OPERATIONS.runtimesDelete, account, target: runtimeId, detail: { runtimeId } }
      attempt(effect)
      const runtimes = readCollection(accountsState(account), "runtimes")
      if (runtimes[runtimeId] === undefined) throw new ColabError("NOT_FOUND", `Fixture runtime ${runtimeId} is not present on ${account}.`)
      finish(effect, () => {
        delete collection(accountsState(account), "runtimes")[runtimeId]
      })
    },
  }

  const runtime: RuntimeProtocol = {
    async openSession(target: { readonly account: string; readonly runtimeId: string }, input: { readonly name: string; readonly path: string }, _signal: AbortSignal): Promise<KernelSession> {
      const entry = () => runtimeEntry(target.account, target.runtimeId)
      const session = {
        id: `fixture-session-${input.name}`,
        name: input.name,
        path: input.path,
        kernelId: `fixture-kernel-${target.runtimeId}`,
      }
      return {
        session,
        async *execute(code: string, options: ExecuteOptions, signal: AbortSignal): AsyncIterable<IopubMessage> {
          const effect: FixtureEffect = {
            operation: OPERATIONS.kernelsExecute,
            account: target.account,
            target: target.runtimeId,
            detail: { runtime: target.runtimeId, session: input.name, code },
          }
          attempt(effect)
          if (options.silent) {
            entry()
            effect.detail = { ...effect.detail, silent: true }
            yield { parentMsgId: "fixture-message", msgType: "status", content: { execution_state: "idle" } }
            return
          }
          if (signal.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" })
          finish(effect, () => {
            const runtimeState = entry()
            runtimeState["executions"] = Number(runtimeState["executions"] ?? 0) + 1
          })
          yield { parentMsgId: "fixture-message", msgType: "stream", content: { name: "stdout", text: "ok\n" } }
          yield { parentMsgId: "fixture-message", msgType: "status", content: { execution_state: "idle" } }
        },
        async interrupt(_signal: AbortSignal) {
          const effect = {
            operation: OPERATIONS.kernelsInterrupt,
            account: target.account,
            target: target.runtimeId,
            detail: { runtime: target.runtimeId, session: input.name },
          }
          attempt(effect)
          finish(effect, () => {
            const runtimeState = entry()
            runtimeState["interrupts"] = Number(runtimeState["interrupts"] ?? 0) + 1
          })
        },
        async restart(_signal: AbortSignal) {
          const effect = { operation: "jupyter.kernels.restart", account: target.account, target: target.runtimeId, detail: { session: input.name } }
          attempt(effect)
          finish(effect, () => {
            const runtimeState = entry()
            runtimeState["restarts"] = Number(runtimeState["restarts"] ?? 0) + 1
          })
        },
        async watchdog(_seconds: number | null, _signal: AbortSignal) {},
        async close() {},
      }
    },
    async kernels(target, _signal): Promise<readonly KernelInfo[]> {
      attempt({ operation: OPERATIONS.kernelsList, account: target.account, target: target.runtimeId, detail: { runtime: target.runtimeId } })
      runtimeEntry(target.account, target.runtimeId)
      return []
    },
    async sessions(target, _signal): Promise<readonly SessionInfo[]> {
      attempt({ operation: OPERATIONS.sessionsList, account: target.account, target: target.runtimeId, detail: { runtime: target.runtimeId } })
      runtimeEntry(target.account, target.runtimeId)
      return []
    },
    files: {
      async list(target, path, _signal): Promise<readonly ContentEntry[] | undefined> {
        attempt({ operation: OPERATIONS.contentsList, account: target.account, target: path, detail: { runtime: target.runtimeId, path } })
        const contents = readCollection(runtimeEntry(target.account, target.runtimeId), "contents")
        const prefix = path.endsWith("/") ? path : `${path}/`
        return Object.entries(contents)
          .filter(([name]) => name.startsWith(prefix))
          .map(([name, value]) => ({
            path: name,
            type: "file" as const,
            size: Buffer.byteLength(typeof value === "string" ? value : JSON.stringify(value), "utf8"),
          }))
      },
      async read(target, path, _signal): Promise<AsyncIterable<Uint8Array>> {
        attempt({ operation: OPERATIONS.contentsGet, account: target.account, target: path, detail: { runtime: target.runtimeId, path } })
        const contents = readCollection(runtimeEntry(target.account, target.runtimeId), "contents")
        const value = contents[path]
        if (typeof value !== "string") throw new ColabError("NOT_FOUND", `Fixture runtime file ${path} does not exist.`)
        return (async function* () {
          yield Buffer.from(value, "utf8")
        })()
      },
      async mkdir(target, path, _signal): Promise<void> {
        attempt({ operation: "jupyter.contents.mkdir", account: target.account, target: path, detail: { runtime: target.runtimeId, path } })
        runtimeEntry(target.account, target.runtimeId)
      },
      async write(target, path, bytes, _signal): Promise<{ readonly bytes: number }> {
        const effect: FixtureEffect = {
          operation: OPERATIONS.contentsSave,
          account: target.account,
          target: path,
          detail: { runtime: target.runtimeId, path },
        }
        attempt(effect)
        const chunks: Buffer[] = []
        for await (const chunk of bytes) chunks.push(Buffer.from(chunk))
        const joined = Buffer.concat(chunks)
        const text = joined.toString("utf8")
        effect.detail = { runtime: target.runtimeId, path, bytes: text, sha256: createHash("sha256").update(joined).digest("hex") }
        finish(effect, () => {
          collection(runtimeEntry(target.account, target.runtimeId), "contents")[path] = text
        })
        return { bytes: joined.byteLength }
      },
    },
  }

  const jobOf = (raw: Record<string, unknown>): EnterpriseJob => {
    const custom = isRecord(raw["customEnvironmentSpec"]) ? raw["customEnvironmentSpec"] : undefined
    const machineSpec = custom !== undefined && isRecord(custom["machineSpec"]) ? custom["machineSpec"] : undefined
    return {
      name: String(raw["name"] ?? ""),
      displayName: String(raw["displayName"] ?? ""),
      state: String(raw["jobState"] ?? "JOB_STATE_UNSPECIFIED"),
      ...(typeof raw["createTime"] === "string" ? { createTime: raw["createTime"] } : {}),
      ...(typeof raw["updateTime"] === "string" ? { endTime: raw["updateTime"] } : {}),
      ...(typeof raw["gcsOutputUri"] === "string" ? { gcsOutputUri: raw["gcsOutputUri"] } : {}),
      ...(machineSpec !== undefined && typeof machineSpec["machineType"] === "string" ? { machineType: machineSpec["machineType"] } : {}),
    }
  }
  const scheduleOf = (raw: Record<string, unknown>): EnterpriseSchedule => ({
    name: String(raw["name"] ?? ""),
    displayName: String(raw["displayName"] ?? ""),
    cron: String(raw["cron"] ?? ""),
    state: String(raw["state"] ?? "STATE_UNSPECIFIED"),
    ...(typeof raw["maxRunCount"] === "number" ? { maxRunCount: raw["maxRunCount"] } : {}),
    ...(typeof raw["startedRunCount"] === "number" ? { startedRunCount: raw["startedRunCount"] } : {}),
    ...(typeof raw["endTime"] === "string" ? { endTime: raw["endTime"] } : {}),
    ...(isRecord(raw["jobRequest"]) ? { jobRequest: clone(raw["jobRequest"]) } : {}),
    ...(typeof raw["maxConcurrentRunCount"] === "number" ? { maxConcurrentRunCount: raw["maxConcurrentRunCount"] } : {}),
    ...(typeof raw["allowQueueing"] === "boolean" ? { allowQueueing: raw["allowQueueing"] } : {}),
  })

  const vertex: VertexApi = {
    async listJobs(account: string, _input: unknown) {
      return Object.values(readCollection(accountsState(account), "jobs")).filter(isRecord).map(jobOf)
    },
    async getJob(account: string, name: string) {
      const raw = readCollection(accountsState(account), "jobs")[name]
      return isRecord(raw) ? jobOf(raw) : undefined
    },
    async createJob(account: string, input: { readonly jobId: string; readonly body: Record<string, unknown> }) {
      const fullName = `projects/fixture-proj/locations/us-central1/notebookExecutionJobs/${input.jobId}`
      const raw = { ...clone(input.body), name: fullName, jobState: "JOB_STATE_PENDING", createTime: "2026-12-01T09:00:00Z", updateTime: "2026-12-01T09:00:00Z" }
      const effect = { operation: OPERATIONS.jobsCreate, account, target: fullName, detail: { jobId: input.jobId } }
      attempt(effect)
      finish(effect, () => {
        collection(accountsState(account), "jobs")[fullName] = raw
      })
      return { job: jobOf(raw), operation: "operations/fixture-job-create" }
    },
    async listJobOperations(_account: string, _job: string) {
      return []
    },
    async deleteJob(account: string, name: string) {
      const effect = { operation: OPERATIONS.jobsDelete, account, target: name, detail: { jobName: name } }
      attempt(effect)
      const jobs = readCollection(accountsState(account), "jobs")
      if (jobs[name] === undefined) throw new ColabError("NOT_FOUND", `Fixture job ${name} does not exist.`)
      finish(effect, () => {
        delete collection(accountsState(account), "jobs")[name]
      })
    },
    async cancelOperation(account: string, operation: string) {
      apply({ operation: OPERATIONS.jobOperationsCancel, account, target: operation.replace(/:cancel$/, ""), detail: { operation } }, () => undefined)
    },
    async listSchedules(account: string, input: { readonly filter?: string } = {}) {
      const exact = /^display_name="(.*)"$/.exec(input.filter ?? "")?.[1]
      return Object.values(readCollection(accountsState(account), "schedules"))
        .filter(isRecord)
        .map(scheduleOf)
        .filter((entry) => exact === undefined || entry.displayName === exact)
    },
    async getSchedule(account: string, name: string) {
      const raw = readCollection(accountsState(account), "schedules")[name]
      return isRecord(raw) ? scheduleOf(raw) : undefined
    },
    async createSchedule(account: string, body: Record<string, unknown>) {
      const effect: FixtureEffect = { operation: OPERATIONS.schedulesCreate, account, target: "" }
      attempt(effect)
      const existing = readCollection(accountsState(account), "schedules")
      const name = `projects/fixture-proj/locations/us-central1/schedules/fixture-schedule-${Object.keys(existing).length + 1}`
      effect.target = name
      const raw = { ...clone(body), name, state: "ACTIVE" }
      finish(effect, () => {
        collection(accountsState(account), "schedules")[name] = raw
      })
      return scheduleOf(raw)
    },
    async updateSchedule(account: string, name: string, body: Record<string, unknown>) {
      const effect = { operation: OPERATIONS.schedulesPatch, account, target: name, detail: { updateMask: body["updateMask"] } }
      attempt(effect)
      const entry = readCollection(accountsState(account), "schedules")[name]
      if (!isRecord(entry)) throw new ColabError("NOT_FOUND", `Fixture schedule ${name} does not exist.`)
      const updated = { ...clone(entry), ...clone(body) }
      finish(effect, () => {
        collection(accountsState(account), "schedules")[name] = updated
      })
      return scheduleOf(updated)
    },
    async pauseSchedule(account: string, name: string) {
      const effect: FixtureEffect = { operation: OPERATIONS.schedulesPause, account, target: name, detail: { scheduleName: name, to: "PAUSED" } }
      attempt(effect)
      const entry = readCollection(accountsState(account), "schedules")[name]
      effect.detail = { scheduleName: name, from: isRecord(entry) ? entry["state"] : undefined, to: "PAUSED" }
      if (!isRecord(entry)) throw new ColabError("NOT_FOUND", `Fixture schedule ${name} does not exist.`)
      finish(effect, () => {
        collection(accountsState(account), "schedules")[name] = { ...entry, state: "PAUSED" }
      })
    },
    async resumeSchedule(account: string, name: string) {
      const effect: FixtureEffect = { operation: OPERATIONS.schedulesResume, account, target: name, detail: { scheduleName: name, to: "ACTIVE" } }
      attempt(effect)
      const entry = readCollection(accountsState(account), "schedules")[name]
      effect.detail = { scheduleName: name, from: isRecord(entry) ? entry["state"] : undefined, to: "ACTIVE" }
      if (!isRecord(entry)) throw new ColabError("NOT_FOUND", `Fixture schedule ${name} does not exist.`)
      finish(effect, () => {
        collection(accountsState(account), "schedules")[name] = { ...entry, state: "ACTIVE" }
      })
    },
    async deleteSchedule(account: string, name: string) {
      const effect = { operation: OPERATIONS.schedulesDelete, account, target: name }
      attempt(effect)
      const schedules = readCollection(accountsState(account), "schedules")
      if (schedules[name] === undefined) throw new ColabError("NOT_FOUND", `Fixture schedule ${name} does not exist.`)
      finish(effect, () => {
        delete collection(accountsState(account), "schedules")[name]
      })
    },
    async listRuntimes(account: string): Promise<readonly EnterpriseRuntime[]> {
      return Object.values(readCollection(accountsState(account), "runtimes"))
        .filter(isRecord)
        .map((entry) => ({
          name: String(entry["name"] ?? ""),
          state: String(entry["runtimeState"] ?? entry["state"] ?? "STATE_UNSPECIFIED"),
          ...(isRecord(entry["machineSpec"]) && typeof entry["machineSpec"]["machineType"] === "string" ? { machineType: entry["machineSpec"]["machineType"] } : {}),
        }))
    },
    async stopRuntime(account: string, name: string) {
      const effect = { operation: OPERATIONS.notebookRuntimesStop, account, target: name }
      attempt(effect)
      const entry = readCollection(accountsState(account), "runtimes")[name]
      if (!isRecord(entry)) throw new ColabError("NOT_FOUND", `Fixture Enterprise runtime ${name} does not exist.`)
      finish(effect, () => {
        collection(accountsState(account), "runtimes")[name] = { ...entry, runtimeState: "STOPPED" }
      })
    },
    async deleteRuntime(account: string, name: string) {
      const effect = { operation: OPERATIONS.notebookRuntimesDelete, account, target: name }
      attempt(effect)
      const runtimes = readCollection(accountsState(account), "runtimes")
      if (runtimes[name] === undefined) throw new ColabError("NOT_FOUND", `Fixture Enterprise runtime ${name} does not exist.`)
      finish(effect, () => {
        delete collection(accountsState(account), "runtimes")[name]
      })
    },
    async listTemplates(account: string) {
      return Object.values(readCollection(accountsState(account), "templates")).filter(isRecord)
    },
  }

  const env: PortEnv = { options, directory, clock, auth, ledger, fetch: (async () => { throw new Error("the fixture world is offline") }) as unknown as typeof fetch }
  const release = createRelease(env, { colab, runtime, check })
  const prices = new FakePrices()
  const deps: Deps = {
    options,
    directory,
    clock,
    auth,
    colab,
    runtime,
    check,
    vertex,
    drive: new FakeDrive(),
    gcs: new FakeGcs(),
    ledger,
    events: createRunEvents(),
    release,
    budget: new FakeBudget(),
    enterprise: new FakeEnterpriseRuns(),
    prices,
    driveSync: new FakeDriveSync(),
    notebooks: new FakeNotebookStore(),
  }

  return {
    root,
    directory,
    stateFile,
    executionPath,
    rawOptions,
    options,
    ledger,
    auth,
    deps,
    state,
    effects,
    attempts,
    armUncertain(operation, match = {}) {
      armed = { operation, ...(match.account === undefined ? {} : { account: match.account }), ...(match.target === undefined ? {} : { target: match.target }) }
    },
    snapshot: () => clone(state),
    save: persist,
    close: () => undefined,
  }
}

export async function seedRuntime(world: FixtureWorld, account: string, id: string, stateFile = false): Promise<void> {
  const record: RuntimeRecord = {
    id,
    account,
    backend: "colab",
    spec: COLAB_FIXTURE_CPU,
    createdAt: "2026-11-20T08:00:00.000Z",
    nonce: "0123456789abcdef0123456789abcdef",
    keep: ["/content/outputs/**"],
    lease: { releaseAfterIdleMinutes: 20, maxHours: 4 },
    state: "ready",
    tier: "SUBSCRIPTION_TIER_FREE",
    calibration: CLEAN_CALIBRATION,
  }
  await world.ledger.putRuntime(record)
  if (stateFile) world.save()
}

export async function seedRun(world: FixtureWorld, input: { readonly runId: string; readonly account: string; readonly runtime: string; readonly state: "running" | "ok" | "cancelled"; readonly startedAt?: string; readonly endedAt?: string }): Promise<void> {
  const startedAt = input.startedAt ?? "2026-11-20T08:10:00.000Z"
  const endedAt = input.endedAt ?? "2026-11-20T08:12:00.000Z"
  await world.ledger.putRun({
    runId: input.runId,
    account: input.account,
    backend: "colab",
    runtime: input.runtime,
    cellIds: ["c1"],
    spec: "CPU",
    startedAt,
    ...(input.state === "running" ? {} : { endedAt }),
    state: input.state,
    outputPaths: [],
    session: `oc-0123456789abcdef0123456789abcdef-${input.runId}`,
  })
}

export interface FixtureHarness {
  readonly ctx: Record<string, unknown>
  readonly accounts: ColabAccounts
  readonly asks: { readonly action: string; readonly resources: readonly string[] }[]
  readonly requests: HarnessAsk[]
  readonly storage: Map<string, unknown>
  readonly handlerCalls: readonly { readonly method: string; readonly account?: string | undefined }[]
  readonly hostSnapshot: () => Promise<HostSnapshot>
  readonly call: (method: string, input: Record<string, unknown>, options?: { readonly sessionID?: string }) => Promise<unknown>
  readonly registeredServers: () => readonly string[]
  dispose: () => Promise<void>
}

export interface HostSnapshot {
  readonly servers: readonly (readonly [string, unknown])[]
  readonly integrations: readonly (readonly [string, unknown])[]
  readonly integrationDetails: readonly (readonly [string, unknown])[]
  readonly mcpList: readonly unknown[]
}

function memoryStorage(): Map<string, unknown> {
  return new Map<string, unknown>()
}

function storageApi(store: Map<string, unknown>) {
  return {
    get: async (key: string) => store.get(key),
    set: async (key: string, value: unknown) => {
      store.set(key, value)
    },
    delete: async (key: string) => {
      store.delete(key)
    },
    remove: async (key: string) => {
      store.delete(key)
    },
    list: async (prefix = "") => [...store.keys()].filter((key) => key.startsWith(prefix)),
    scan: async ({ prefix }: { readonly prefix: string }) => ({
      entries: [...store.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => ({ key, value })),
    }),
  }
}

/** A faithful public registration harness over one fixture world, with real dynamic accounts storage when requested. */
export async function openFixtureHarness(
  world: FixtureWorld,
  input: {
    readonly decide: (request: HarnessAsk) => void | Promise<void>
    readonly syncAccounts?: boolean
    readonly storage?: Map<string, unknown>
  },
): Promise<FixtureHarness> {
  const store = input.storage ?? memoryStorage()
  const asks: { readonly action: string; readonly resources: readonly string[] }[] = []
  const requests: HarnessAsk[] = []
  const decide = input.decide
  const registration: {
    current?: {
      readonly definition: { readonly id: string }
      readonly handlers: Readonly<Record<string, (envelope: unknown, context: { readonly signal: AbortSignal; readonly error: (type: string, message: string, data: { readonly code: string; readonly next: string }) => unknown }) => Promise<unknown>>>
    }
  } = {}
  const servers = new Map<string, unknown>()
  const integrations = new Map<string, { name: string; method?: { readonly method: { readonly id: string; readonly type: "oauth" } } }>()
  const session = { agent: "build", permissions: [] as { action: string; resource: string; effect: "allow" }[] }
  const agent = { id: "build", permissions: [{ action: "*", resource: "*", effect: "allow" as const }] }
  let disposed = false

  const ctx: Record<string, unknown> = {
    app: { version: "2.6.7" },
    location: { directory: world.directory },
    options: world.rawOptions,
    storage: storageApi(store),
    agent: {
      async list() {
        return { data: [agent] }
      },
      async get(request: { readonly agentID: string }) {
        if (request.agentID !== agent.id) throw Object.assign(new Error(`Agent not found: ${request.agentID}`), { _tag: "Agent.NotFoundError" })
        return { data: { permissions: [...agent.permissions] } }
      },
      async transform(callback: (editor: { list(): unknown[]; update(id: string, update: (value: unknown) => void): void }) => void) {
        callback({
          list: () => [agent],
          update(id: string, update: (value: unknown) => void) {
            if (id === agent.id) update(agent)
          },
        })
        return { dispose: async () => undefined }
      },
    },
    tool: {
      async transform(callback: (editor: { namespace(value: unknown): void; add(tool: unknown): void; list(): unknown[]; update(): void }) => void) {
        callback({ namespace: () => undefined, add: () => undefined, list: () => [], update: () => undefined })
        return { dispose: async () => undefined }
      },
    },
    session: {
      async get(request: { readonly sessionID: string }) {
        if (request.sessionID !== "s1") throw Object.assign(new Error(`Session not found: ${request.sessionID}`), { _tag: "Session.NotFoundError" })
        return session
      },
    },
    event: {
      subscribe: (options: { readonly signal?: AbortSignal }) => ({
        [Symbol.asyncIterator]() {
          return {
            next: () =>
              new Promise<IteratorResult<never>>((resolve) => {
                const done = () => resolve({ done: true, value: undefined as never })
                if (options.signal?.aborted) return done()
                options.signal?.addEventListener("abort", done, { once: true })
              }),
            return: async () => ({ done: true, value: undefined as never }),
          }
        },
      }),
    },
    permission: {
      async assert(request: HarnessAsk) {
        asks.push({ action: request.action, resources: request.resources })
        requests.push(request)
        await decide(request)
      },
      async hook() {
        return { dispose: async () => undefined }
      },
    },
    rpc: {
      async register(definition: { readonly id: string }, handlers: NonNullable<typeof registration.current>["handlers"]) {
        registration.current = { definition, handlers }
        return {
          events: { emit: async () => undefined },
          dispose: async () => {
            disposed = true
            registration.current = undefined
          },
        }
      },
    },
    mcp: {
      async list() {
        return {
          data: [...servers.keys()].map((name) => ({ name, integrationID: name, status: { status: "pending" } })),
        }
      },
      async transform(callback: (editor: unknown) => void) {
        const editor = {
          list: () => [...servers.entries()],
          get: (name: string) => servers.get(name),
          set: (name: string, config: unknown) => {
            servers.set(name, config)
            if (!integrations.has(name)) integrations.set(name, { name: "" })
          },
          add: (name: string, config: unknown) => {
            servers.set(name, config)
            if (!integrations.has(name)) integrations.set(name, { name: "" })
          },
          update: (name: string, update: (config: unknown) => void) => {
            const held = servers.get(name)
            if (held !== undefined) update(held)
          },
          remove: (name: string) => {
            servers.delete(name)
            integrations.delete(name)
          },
        }
        callback(editor)
        return { dispose: async () => undefined }
      },
      async reload() {
        return undefined
      },
    },
    integration: {
      async get(request?: { readonly integrationID?: string }) {
        const id = request?.integrationID ?? ""
        const entry = integrations.get(id)
        return { data: { methods: entry?.method === undefined ? [] : [{ id: entry.method.method.id, type: entry.method.method.type }] } }
      },
      async transform(callback: (editor: unknown) => void) {
        const editor = {
          list: () => [...integrations.entries()].map(([id, entry]) => ({ id, name: entry.name })),
          get: (id: string) => {
            const entry = integrations.get(id)
            return entry === undefined ? undefined : { id, name: entry.name }
          },
          update: (id: string, update: (integration: { id: string; name: string }) => void) => {
            const entry = integrations.get(id) ?? { name: "" }
            const ref = { id, name: entry.name }
            update(ref)
            integrations.set(id, { ...entry, name: ref.name })
          },
          method: {
            list: (id: string) => {
              const entry = integrations.get(id)
              return entry?.method === undefined ? [] : [{ id: entry.method.method.id, type: entry.method.method.type }]
            },
            remove: (id: string, method: { readonly id: string }) => {
              const entry = integrations.get(id)
              if (entry !== undefined && entry.method?.method.id === method.id) integrations.set(id, { name: entry.name })
            },
            update: (value: { readonly integrationID: string; readonly method: { readonly id: string; readonly type: "oauth" } }) => {
              const entry = integrations.get(value.integrationID) ?? { name: "" }
              integrations.set(value.integrationID, { ...entry, method: value })
            },
          },
        }
        callback(editor)
        return { dispose: async () => undefined }
      },
      connection: {
        active: async () => undefined,
        resolve: async () => undefined,
        status: async () => undefined,
      },
    },
  }

  const accounts = await registerColabAccounts(ctx as never, {
    manifest,
    rawOptions: world.rawOptions,
    options: world.options,
    host: { active: async () => undefined, resolve: async () => undefined },
    deferSync: true,
  })
  if (input.syncAccounts === true) await accounts.sync()
  const profiles = (): readonly ResolvedAccount[] => accounts.resolvedProfiles()
  const rawHandlers = createHandlers({
    deps: world.deps,
    manifest,
    version,
    hostVersion: "2.6.7",
    profiles: profiles(),
    getProfiles: profiles,
    problems: accounts.problems(),
    accountEvents: silentAccountEvents,
    addAccount: (value?: DynamicAccountAddInput): Promise<DynamicAccountAddOutput> => accounts.add(value),
    removeAccount: (value?: DynamicAccountRemoveInput): Promise<DynamicAccountRemoveOutput> => accounts.remove(value ?? { alias: "" }),
  })
  const handlerCalls: { readonly method: string; readonly account?: string | undefined }[] = []
  const handlers = Object.fromEntries(
    Object.entries(rawHandlers).map(([method, handler]) => {
      const original = handler as { readonly run: (input: unknown, call: unknown) => Promise<unknown> }
      return [
        method,
        {
          ...(handler as object),
          async run(input: unknown, call: unknown) {
            const account = isRecord(call) && typeof call["account"] === "string" ? call["account"] : undefined
            handlerCalls.push({ method, ...(account === undefined ? {} : { account }) })
            return await original.run(input, call)
          },
        },
      ]
    }),
  ) as typeof rawHandlers
  await register(ctx as never, manifest, handlers, { execution: { path: world.executionPath } })

  const hostSnapshot = async (): Promise<HostSnapshot> => {
    const mcp = ctx.mcp as { readonly list: () => Promise<{ readonly data: readonly unknown[] }> }
    const integrationApi = ctx.integration as {
      readonly get: (request: { readonly integrationID: string }) => Promise<{ readonly data?: unknown }>
    }
    const listed = await mcp.list()
    const ids = [...integrations.keys()].sort()
    const details = await Promise.all(
      ids.map(async (id) => {
        const integration = await integrationApi.get({ integrationID: id })
        return [id, snapshotData(integration.data ?? null)] as const
      }),
    )
    return {
      servers: [...servers.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([name, config]) => [name, snapshotData(config)] as const),
      integrations: [...integrations.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([id, entry]) => [id, snapshotData(entry)] as const),
      integrationDetails: details,
      mcpList: snapshotData(listed.data) as readonly unknown[],
    }
  }

  return {
    ctx,
    accounts,
    asks,
    requests,
    storage: store,
    handlerCalls,
    hostSnapshot,
    async call(method, inputValue, options = {}) {
      if (disposed || registration.current === undefined) throw new Error("the fixture harness holds no registration")
      const handler = registration.current.handlers[method]
      if (handler === undefined) throw new Error(`the fixture harness holds no method ${method}`)
      const answer = await handler(
        { sessionID: options.sessionID ?? "s1", input: inputValue, consumer: "consumer:colab" },
        {
          signal: new AbortController().signal,
          error: (_type: string, message: string, data: { readonly code: string; readonly next: string }) => new DeclaredFailure(message, data),
        },
      )
      if (answer instanceof DeclaredFailure) throw answer
      return answer
    },
    registeredServers: () => [...servers.keys()],
    async dispose() {
      if (disposed) return
      await accounts.detach().catch(() => undefined)
      disposed = true
      registration.current = undefined
    },
  }
}

export function accountAliases(answer: unknown): string[] {
  const accounts = isRecord(answer) ? answer["accounts"] : undefined
  return Array.isArray(accounts) ? accounts.map((entry) => (isRecord(entry) ? String(entry["account"] ?? "") : "")) : []
}

export function accountEntries(answer: unknown): Record<string, unknown>[] {
  const accounts = isRecord(answer) ? answer["accounts"] : undefined
  return Array.isArray(accounts) ? accounts.filter(isRecord) : []
}

export type { MethodCall }
