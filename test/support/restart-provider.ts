/**
 * A stateful synthetic provider that survives a restart: its runtime state, credentials and counted effects live in one
 * JSON file, while the run ledger and plan journal are the plugin's real file ledger and SQLite execution journal. A
 * fresh world opens the same files, so a replay after restart meets the same provider state and no in-memory shortcut.
 */
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { accountsFor } from "../../src/accounts.js"
import { createHandlers } from "../../src/handlers/index.js"
import { manifest, version } from "../../src/manifest.js"
import { loadOptions } from "../../src/options.js"
import { createAuth } from "../../src/provider/auth/index.js"
import type { AuthHost, HostConnection, HostCredential } from "../../src/provider/auth/host.js"
import { FileLedger } from "../../src/provider/ledger/store.js"
import type {
  ColabApi,
  ColabRuntime,
  ContentEntry,
  ExecuteOptions,
  IopubMessage,
  KernelInfo,
  KernelSession,
  RuntimeProtocol,
  RuntimeSpecKey,
  RuntimeTarget,
  SessionInfo,
  SubscriptionTier,
} from "../../src/provider/ports.js"
import { fakeDeps, type Fakes } from "../fakes/index.js"
import { storedCredential } from "../fakes/auth-http.js"
import { silentAccountEvents } from "./account-events.js"

export interface ProviderEffect {
  readonly operation: string
  readonly account: string
  readonly target: string
  readonly detail?: Readonly<Record<string, unknown>>
}

interface PersistedRuntime {
  readonly name: string
  readonly account: string
  readonly spec: RuntimeSpecKey
}

interface PersistedSession {
  readonly id: string
  readonly name: string
  readonly path: string
  readonly kernelId: string
  interrupted: number
  restarted: number
  executed: number
}

export interface ProviderState {
  readonly version: 1
  credentials: Record<string, HostCredential>
  runtimes: Record<string, PersistedRuntime>
  requests: Record<string, string>
  effects: ProviderEffect[]
  sessions: Record<string, PersistedSession[]>
  contents: Record<string, Record<string, string>>
  directories: Record<string, string[]>
  reports: { integrationID: string; message: string }[]
}

const emptyState = (): ProviderState => ({
  version: 1,
  credentials: {},
  runtimes: {},
  requests: {},
  effects: [],
  sessions: {},
  contents: {},
  directories: {},
  reports: [],
})

const saveState = (path: string, state: ProviderState): void => {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.tmp-${randomUUID()}`
  writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`)
  renameSync(temp, path)
}

export class StatefulProvider {
  private state: ProviderState

  private constructor(
    private readonly path: string,
    state: ProviderState,
  ) {
    this.state = state
  }

  static open(path: string, seed?: (provider: StatefulProvider) => void): StatefulProvider {
    const exists = existsSync(path)
    const state = exists ? (JSON.parse(readFileSync(path, "utf8")) as ProviderState) : emptyState()
    const provider = new StatefulProvider(path, state)
    if (!exists && seed !== undefined) {
      seed(provider)
      provider.save()
    }
    return provider
  }

  snapshot(): ProviderState {
    return structuredClone(this.state)
  }

  save(): void {
    saveState(this.path, this.state)
  }

  putCredential(integrationID: string, credential: HostCredential): void {
    this.state.credentials[integrationID] = credential
    this.save()
  }

  deleteCredential(integrationID: string): void {
    delete this.state.credentials[integrationID]
    this.save()
  }

  credential(integrationID: string): HostCredential | undefined {
    return this.state.credentials[integrationID]
  }

  record(operation: string, account: string, target: string, detail?: Readonly<Record<string, unknown>>): void {
    this.state.effects.push({ operation, account, target, ...(detail === undefined ? {} : { detail }) })
    this.save()
  }

  effects(operation?: string): readonly ProviderEffect[] {
    return operation === undefined ? [...this.state.effects] : this.state.effects.filter((effect) => effect.operation === operation)
  }

  content(runtimeId: string, path: string): string | undefined {
    const encoded = this.state.contents[runtimeId]?.[path]
    return encoded === undefined ? undefined : Buffer.from(encoded, "base64").toString("utf8")
  }

  host(): AuthHost & { readonly integrationIDFor: (alias: string) => string } {
    const provider = this
    const integrationIDFor = (alias: string): string => `colab-${alias}`
    return {
      integrationIDFor,
      async active(integrationID: string): Promise<HostConnection | undefined> {
        return provider.state.credentials[integrationID] === undefined ? undefined : { id: `cred_${integrationID}`, type: "credential" }
      },
      async resolve(connection: HostConnection): Promise<HostCredential | undefined> {
        const id = String(connection.id ?? "").replace(/^cred_/, "")
        return provider.state.credentials[id]
      },
      async report(integrationID: string, _connection: HostConnection, message: string): Promise<void> {
        provider.state.reports.push({ integrationID, message })
        provider.save()
      },
    }
  }

  colab(): ColabApi {
    const provider = this
    return {
      async listRuntimeSpecs() {
        return [
          { key: { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" }, eligible: true },
          { key: { variant: "VARIANT_GPU", shape: "SHAPE_STANDARD", accelerator: "T4" }, eligible: true },
        ]
      },
      async getSubscription(): Promise<SubscriptionTier> {
        return "SUBSCRIPTION_TIER_FREE"
      },
      async listRuntimes(account: string): Promise<readonly ColabRuntime[]> {
        return Object.values(provider.state.runtimes)
          .filter((runtime) => runtime.account === account)
          .map((runtime) => ({ name: runtime.name, spec: runtime.spec }))
      },
      async getRuntime(account: string, runtimeId: string): Promise<{ runtime: ColabRuntime } | undefined> {
        const runtime = provider.state.runtimes[runtimeId]
        if (runtime === undefined || runtime.account !== account) return undefined
        return { runtime: { name: runtime.name, spec: runtime.spec } }
      },
      async createRuntime(account, input) {
        const joined = provider.state.requests[input.requestId]
        const id = joined ?? input.runtimeId
        if (joined === undefined) {
          provider.state.effects.push({ operation: "runtime.create", account, target: id })
          provider.state.requests[input.requestId] = id
        }
        provider.state.runtimes[id] = { name: `runtimes/${id}`, account, spec: input.spec }
        provider.save()
        return { done: true, runtime: { name: `runtimes/${id}`, spec: input.spec }, operation: `operations/${input.requestId}` }
      },
      async deleteRuntime(account: string, runtimeId: string) {
        const runtime = provider.state.runtimes[runtimeId]
        if (runtime === undefined) return
        provider.state.effects.push({ operation: "runtime.delete", account, target: runtimeId })
        delete provider.state.runtimes[runtimeId]
        provider.save()
      },
    }
  }

  runtime(): RuntimeProtocol {
    const provider = this
    return {
      async openSession(target: RuntimeTarget, input: { readonly name: string; readonly path: string }): Promise<KernelSession> {
        const list = provider.state.sessions[target.runtimeId] ?? []
        let session = list.find((entry) => entry.name === input.name)
        if (session === undefined) {
          session = { id: randomUUID(), name: input.name, path: input.path, kernelId: randomUUID(), interrupted: 0, restarted: 0, executed: 0 }
          provider.state.sessions[target.runtimeId] = [...list, session]
          provider.save()
        }
        const held = session
        let gateOpen = (): void => undefined
        const gate = new Promise<void>((resolve) => {
          gateOpen = resolve
        })
        const isLong = (code: string) => code.includes("while True")
        return {
          session: { id: held.id, name: held.name, path: held.path, kernelId: held.kernelId },
          async *execute(code: string, options: ExecuteOptions, signal: AbortSignal): AsyncIterable<IopubMessage> {
            if (options.silent) {
              yield { parentMsgId: randomUUID(), msgType: "status", content: { execution_state: "idle" } }
              return
            }
            held.executed += 1
            provider.state.effects.push({ operation: "jupyter.kernels.execute", account: target.account, target: target.runtimeId })
            provider.save()
            const parentMsgId = randomUUID()
            yield { parentMsgId, msgType: "stream", content: { name: "stdout", text: isLong(code) ? "running\n" : "ok\n" } }
            if (isLong(code)) {
              if (signal.aborted) {
                throw Object.assign(new Error("aborted"), { name: "AbortError" })
              }
              await new Promise<void>((resolve) => {
                signal.addEventListener("abort", () => resolve(), { once: true })
                void gate.then(() => resolve())
              })
              if (signal.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" })
            }
            yield { parentMsgId, msgType: "status", content: { execution_state: "idle" } }
          },
          async interrupt() {
            held.interrupted += 1
            provider.state.effects.push({ operation: "jupyter.kernels.interrupt", account: target.account, target: target.runtimeId })
            provider.save()
            gateOpen()
          },
          async restart() {
            held.restarted += 1
            provider.state.effects.push({ operation: "jupyter.kernels.restart", account: target.account, target: target.runtimeId })
            provider.save()
            gateOpen()
          },
          async watchdog() {
            // The watchdog's silent requests are bounded control traffic, not notebook effects.
          },
          async close() {},
        }
      },
      async kernels(): Promise<readonly KernelInfo[]> {
        return []
      },
      async sessions(target: RuntimeTarget): Promise<readonly SessionInfo[]> {
        return (provider.state.sessions[target.runtimeId] ?? []).map((entry) => ({ id: entry.id, name: entry.name, path: entry.path, kernelId: entry.kernelId }))
      },
      files: {
        async list(target: RuntimeTarget, path: string): Promise<readonly ContentEntry[] | undefined> {
          const files = provider.state.contents[target.runtimeId] ?? {}
          const prefix = path.endsWith("/") ? path : `${path}/`
          return Object.entries(files)
            .filter(([name]) => name.startsWith(prefix))
            .map(([name, bytes]) => ({ path: name, type: "file" as const, size: Buffer.from(bytes, "base64").byteLength }))
        },
        async read(target: RuntimeTarget, path: string): Promise<AsyncIterable<Uint8Array>> {
          const text = provider.content(target.runtimeId, path)
          if (text === undefined) throw Object.assign(new Error("missing"), { code: "NOT_FOUND" })
          return (async function* () {
            yield Buffer.from(text, "utf8")
          })()
        },
        async mkdir(target: RuntimeTarget, path: string): Promise<void> {
          const dirs = provider.state.directories[target.runtimeId] ?? ["/", "/content"]
          const normal = path.replace(/\/+$/, "") || "/"
          if (!dirs.includes(normal)) dirs.push(normal)
          provider.state.directories[target.runtimeId] = dirs
          provider.save()
        },
        async write(target: RuntimeTarget, path: string, bytes: AsyncIterable<Uint8Array>): Promise<{ readonly bytes: number }> {
          const chunks: Buffer[] = []
          for await (const chunk of bytes) chunks.push(Buffer.from(chunk))
          const joined = Buffer.concat(chunks)
          const runtime = provider.state.contents[target.runtimeId] ?? {}
          runtime[path] = joined.toString("base64")
          provider.state.contents[target.runtimeId] = runtime
          provider.state.effects.push({ operation: "jupyter.contents.save", account: target.account, target: `${target.runtimeId}:${path}` })
          provider.save()
          return { bytes: joined.byteLength }
        },
      },
    }
  }
}

export interface RestartWorld {
  readonly provider: StatefulProvider
  readonly deps: ReturnType<typeof fakeDeps>["deps"]
  readonly fakes: Fakes
  readonly authHost: ReturnType<StatefulProvider["host"]>
  readonly root: string
  readonly executionPath: string
}

export function openRestartWorld(input: {
  readonly root: string
  readonly options: Readonly<Record<string, unknown>>
  readonly stateFile?: string
}): RestartWorld {
  const stateFile = input.stateFile ?? join(input.root, "provider-state.json")
  const executionPath = join(input.root, "execution.sqlite")
  const directory = join(input.root, "project")
  mkdirSync(directory, { recursive: true })
  const provider = StatefulProvider.open(stateFile, (fresh) => {
    const options = loadOptions(input.options)
    for (const account of options.accounts) {
      const integrationID = `colab-${account.alias}`
      const granted =
        account.backend === "enterprise"
          ? ["https://www.googleapis.com/auth/cloud-platform"]
          : [
              "https://www.googleapis.com/auth/colaboratory",
              "https://www.googleapis.com/auth/colaboratory.readonly",
              "https://www.googleapis.com/auth/drive.file",
            ]
      fresh.putCredential(
        integrationID,
        storedCredential({
          now: Date.parse("2026-11-17T09:00:00.000Z"),
          granted: ["openid", "https://www.googleapis.com/auth/userinfo.email", ...granted],
          access: account.backend === "enterprise" ? "read" : "write",
          email: `${account.alias}@example.test`,
          verified: true,
          accessToken: `synthetic-${account.alias}-access`,
          refresh: `synthetic-${account.alias}-refresh`,
        }),
      )
    }
  })
  const { deps: base, fakes } = fakeDeps({ options: input.options, directory })
  const options = loadOptions(input.options)
  const ledger = new FileLedger(join(input.root, "ledger"), { ledgerDays: 90, clock: base.clock })
  const authHost = provider.host()
  const integrationIDs = new Map(options.accounts.map((account) => [account.alias, `colab-${account.alias}`]))
  const auth = createAuth({
    options,
    clock: base.clock,
    host: authHost,
    integrationIDs,
    fetch: (async () => {
      throw new Error("the restart provider is offline")
    }) as unknown as typeof fetch,
    env: {},
  })
  const deps = {
    ...base,
    ledger,
    auth,
    colab: provider.colab(),
    runtime: provider.runtime(),
  }
  return { provider, deps, fakes, authHost, root: input.root, executionPath }
}

export function handlersFor(world: RestartWorld) {
  return createHandlers({
    deps: world.deps,
    manifest,
    version,
    hostVersion: "2.6.7",
    profiles: accountsFor(manifest, world.deps.options),
    problems: [],
    accountEvents: silentAccountEvents,
  })
}
