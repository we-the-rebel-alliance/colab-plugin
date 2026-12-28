/**
 * The account layer: the profile schema the manifest declares, one Agent Platform MCP server per alias, the plugin's
 * Google sign-in on each server's integration, and the status rows.
 *
 * OpenCode owns sign-in; the contract's `accounts` module names and registers the servers (mechanism `mcp`, §5). This
 * module supplies only what the plugin knows: the server config, the Google auth method for an interactive alias, and
 * the profile defaults the provider reads. A headless profile (adc, token) registers its server but signs in to
 * nothing: its own calls use application default credentials or the token variable, as before.
 */
import type { Plugin } from "@opencode/plugin"
import {
  accountLabel,
  accountName,
  accountsOf,
  createDynamicAccountsManager,
  registerAccounts,
  type AccountProfile,
  type AccountsRegistration,
  type AccountStorage,
  type DynamicAccountAddInput,
  type DynamicAccountAddOutput,
  type DynamicAccountRemoveInput,
  type DynamicAccountRemoveOutput,
  type DynamicAccountsManager,
} from "@we-the-rebel-alliance/plugin-contract/accounts"
import { PLUGIN_NAME } from "./constants.js"
import { ColabError } from "./domain/errors.js"
import type { Manifest } from "./manifest.js"
import { AccountSchema, loadOptions, type Options, type ResolvedAccount } from "./options.js"
import { attachAuthHost, authMethodsFor, integrationNames } from "./provider/auth/index.js"
import type { AuthHost, HostConnection, HostCredential } from "./provider/auth/host.js"
import { notebookMcpServer } from "./provider/notebook-mcp.js"

/** The profile's fields, each optional so `{}` is a valid profile. */
export const PROFILE_SCHEMA = {
  type: "object",
  description: "One profile per account alias; every field is optional.",
  properties: {
    backend: { type: "string", enum: ["colab", "enterprise"], default: "colab", description: "colab for a consumer runtime, enterprise for Colab Enterprise jobs and schedules." },
    mode: { type: "string", enum: ["interactive", "adc", "token"], default: "interactive", description: "interactive signs in with Google; adc uses application default credentials; token reads an environment variable." },
    access: { type: "string", enum: ["read", "write"], description: "read refuses every change on this account; write allows plans and commits." },
    drive: { type: "boolean", description: "Whether Drive notebooks are read and pushed on this account." },
    project: { type: "string", minLength: 1, description: "The Google Cloud project for an enterprise account." },
    region: { type: "string", minLength: 1, description: "The Vertex AI region for an enterprise account." },
    outputBucket: { type: "string", pattern: "^gs://[^/]+(?:/.*)?$", description: "The gs:// bucket and prefix Enterprise jobs write their output notebook to." },
    serviceAccount: { type: "string", format: "email", description: "The service account an Enterprise job runs as." },
    runAsUser: { type: "boolean", default: false, description: "Run Enterprise jobs as the signed-in user instead of a service account." },
    oauthClient: { type: "string", description: "This account's OAuth client: Google's downloaded client JSON, or <clientId>:<clientSecret>." },
    scopes: { type: "array", items: { type: "string", minLength: 1 }, description: "Extra OAuth scopes to request at sign-in." },
    tokenEnv: { type: "string", pattern: "^[A-Z_][A-Z0-9_]*$", description: "The environment variable holding an access token in token mode." },
    impersonate: { type: "string", format: "email", description: "A service account to impersonate with application default credentials." },
    budget: {
      type: "object",
      description: "The account's optional daily budget.",
      properties: {
        enterpriseUsdDaily: { type: "number", exclusiveMinimum: 0 },
        runtimeHoursDaily: { type: "number", exclusiveMinimum: 0 },
        action: { type: "string", enum: ["warn", "refuse"], default: "warn" },
      },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
} as const

/** The part of `ctx.integration.transform`'s editor this module uses, so host types stay in setup. */
interface IntegrationEditor {
  get(id: string): { readonly id: string; name: string } | undefined
  update(id: string, update: (integration: { readonly id: string; name: string }) => void): void
  readonly method: {
    list(id: string): readonly { readonly id: string; readonly type: string }[]
    remove(id: string, method: { readonly id: string }): void
    update(input: Readonly<Record<string, unknown>>): void
  }
}

/** The parts of the host context account registration needs. */
type AccountsContext = Pick<Plugin.Context, "integration" | "mcp" | "event"> & { readonly storage?: unknown }

/** What registering the servers and attaching the plugin's sign-in did, and what it could not. */
export interface ColabAccounts {
  readonly registration: AccountsRegistration
  /** alias → the integration id that holds the alias's sign-in, which the provider reads at call time. */
  readonly integrationIDs: Map<string, string>
  profiles(): readonly AccountProfile[]
  resolvedProfiles(): readonly ResolvedAccount[]
  sync(): Promise<AccountsRegistration>
  add(input?: DynamicAccountAddInput): Promise<DynamicAccountAddOutput>
  remove(input: DynamicAccountRemoveInput): Promise<DynamicAccountRemoveOutput>
  problems(): readonly string[]
  revoke(alias: string): Promise<void>
  detach(): Promise<void>
}

/** Non-secret per-alias summary returned by `accounts_list`. */
export interface AccountListEntry {
  readonly account: string
  readonly server: string
  readonly backend: "colab" | "enterprise"
  readonly mode: "interactive" | "adc" | "token"
  readonly integrationID?: string
  readonly credentialID?: string
  readonly label?: string
  readonly active: boolean
}

const MCP_STARTUP_POLL_MS = 250
const MCP_STARTUP_WINDOW_MS = 10_000
const MCP_RESUBSCRIBE_MS = 5_000
const WATCHED_EVENTS = ["integration.updated", "mcp.status.changed", "credential.updated", "credential.switched"] as const

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

function hostStorageOf(ctx: AccountsContext): AccountStorage | undefined {
  const candidate = ctx.storage
  if (typeof candidate !== "object" || candidate === null) return undefined
  const record = candidate as { get?: unknown; set?: unknown }
  if (typeof record.get !== "function" || typeof record.set !== "function") return undefined
  return candidate as AccountStorage
}

function strictAddOutput(value: DynamicAccountAddOutput): DynamicAccountAddOutput {
  return {
    alias: value.alias,
    name: value.name,
    addedAt: value.addedAt,
    ...(value.label === undefined ? {} : { label: value.label }),
    ...(value.ownerId === undefined ? {} : { ownerId: value.ownerId }),
    problems: [...value.problems],
  }
}

function strictRemoveOutput(value: DynamicAccountRemoveOutput): DynamicAccountRemoveOutput {
  return {
    alias: value.alias,
    name: value.name,
    removed: true,
    problems: [...value.problems],
  }
}

function resolveDynamicProfile(alias: string, raw: unknown): ResolvedAccount {
  const stripped: Record<string, unknown> = {}
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (value !== undefined) Object.defineProperty(stripped, key, { value, enumerable: true, writable: true, configurable: true })
    }
  } else if (raw !== undefined) {
    throw new ColabError("INPUT_INVALID", `Dynamic account profile for "${alias}" must be an object.`, {
      next: "Pass a valid Colab account profile object or omit profile.",
    })
  }
  const parsed = AccountSchema.safeParse(stripped)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new ColabError("INPUT_INVALID", `Dynamic account profile for "${alias}" is invalid: ${issue?.message ?? "invalid profile"}.`, {
      next: "Pass only valid Colab account profile fields.",
    })
  }
  const account = parsed.data
  return {
    alias,
    backend: account.backend,
    mode: account.mode,
    access: account.access ?? "read",
    drive: account.drive ?? account.backend === "colab",
    runAsUser: account.runAsUser,
    ...(account.project !== undefined ? { project: account.project } : {}),
    ...(account.region !== undefined ? { region: account.region } : {}),
    ...(account.outputBucket !== undefined ? { outputBucket: account.outputBucket } : {}),
    ...(account.serviceAccount !== undefined ? { serviceAccount: account.serviceAccount } : {}),
    ...(account.tokenEnv !== undefined ? { tokenEnv: account.tokenEnv } : {}),
    ...(account.impersonate !== undefined ? { impersonate: account.impersonate } : {}),
    ...(account.oauthClient !== undefined ? { oauthClient: account.oauthClient } : {}),
    ...(account.scopes !== undefined ? { scopes: account.scopes } : {}),
    ...(account.budget !== undefined ? { budget: account.budget } : {}),
  }
}

function sanitizeLabel(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined
  const clean = raw.replace(/\p{Cc}+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 200)
  return clean === "" ? undefined : clean
}

/** Calls `handle` for each event of `types` until `signal` aborts or the stream ends. */
async function forEachIntegrationEvent(
  subscribe: Plugin.Context["event"]["subscribe"],
  signal: AbortSignal,
  handle: (event: unknown) => void,
): Promise<void> {
  const rawStream: unknown = subscribe({ types: [...WATCHED_EVENTS], signal })
  if (!rawStream || typeof (rawStream as AsyncIterable<unknown>)[Symbol.asyncIterator] !== "function") return
  const iterator = (rawStream as AsyncIterable<unknown>)[Symbol.asyncIterator]()
  let stop = () => {}
  const aborted = new Promise<undefined>((resolve) => {
    stop = () => resolve(undefined)
  })
  signal.addEventListener("abort", stop, { once: true })
  try {
    while (!signal.aborted) {
      const result = await Promise.race([iterator.next(), aborted])
      if (!result || result.done) return
      handle(result.value)
    }
  } finally {
    signal.removeEventListener("abort", stop)
    void iterator.return?.()?.catch(() => undefined)
  }
}

/** Waits `ms`, or less if `signal` aborts first. Never rejects. */
function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener("abort", done, { once: true })
  })
}

/** Read one alias's non-secret connection details without mutating active credentials. */
export async function accountDetailsFor(
  ctx: Pick<Plugin.Context, "mcp" | "integration">,
  integrationIDs: ReadonlyMap<string, string>,
  profile: ResolvedAccount,
): Promise<AccountListEntry> {
  const server = accountName(PLUGIN_NAME, profile.alias)
  const listed = await ctx.mcp.list().catch(() => ({ data: [] }))
  const entry = listed.data.find((candidate) => candidate.name === server)
  const mcpIntegrationID = typeof entry?.integrationID === "string" && entry.integrationID !== "" ? entry.integrationID : undefined
  const integrationID = mcpIntegrationID ?? integrationIDs.get(profile.alias)
  if (profile.mode !== "interactive") {
    const active =
      profile.mode === "token"
        ? Boolean(profile.tokenEnv && process.env[profile.tokenEnv]?.trim())
        : entry?.status.status === "connected" || Boolean(profile.project || profile.impersonate || process.env["GOOGLE_APPLICATION_CREDENTIALS"])
    return {
      account: profile.alias,
      server,
      backend: profile.backend,
      mode: profile.mode,
      ...(mcpIntegrationID === undefined ? {} : { integrationID: mcpIntegrationID }),
      active,
    }
  }
  const activeConn = integrationID === undefined ? undefined : await ctx.integration.connection.active(integrationID).catch(() => undefined)
  const credentialID = activeConn?.type === "credential" && typeof activeConn.id === "string" && activeConn.id !== "" ? activeConn.id : undefined
  const rawLabel = (activeConn as { readonly label?: unknown } | undefined)?.label
  const label = activeConn?.type === "credential" ? sanitizeLabel(rawLabel) : undefined
  return {
    account: profile.alias,
    server,
    backend: profile.backend,
    mode: profile.mode,
    ...(integrationID === undefined ? {} : { integrationID }),
    ...(credentialID === undefined ? {} : { credentialID }),
    ...(label === undefined ? {} : { label }),
    active: activeConn !== undefined || entry?.status.status === "connected",
  }
}

/**
 * Register one Agent Platform MCP server per alias and put the plugin's Google sign-in on each interactive alias's
 * server integration.
 *
 * OpenCode creates a server's integration after `registerAccounts` returns, so the attach is retried for a short
 * startup window and again whenever an integration changes. A failure is recorded for status, never thrown: a server
 * whose sign-in could not be attached still appears, and status names the problem.
 *
 * The server's own generic OAuth method is removed: Google Cloud requires an OAuth client configured for the MCP
 * server, and the plugin's form is where the person enters it. The integration the host gives the server is the one
 * the plugin's own reads resolve, so an interactive account signs in once.
 */
export async function registerColabAccounts(
  ctx: AccountsContext,
  input: {
    readonly manifest: Manifest
    readonly rawOptions: Readonly<Record<string, unknown>>
    readonly options: Options
    readonly host: AuthHost
    readonly integrationIDs?: Map<string, string>
    readonly problems?: string[]
    readonly onRevoke?: (alias: string) => void | Promise<void>
    readonly onAccountsChanged?: () => void
    /** When true, defer `manager.sync()` / `registerAccounts()` until the caller invokes `sync()` after `register(...)`. */
    readonly deferSync?: boolean
  },
): Promise<ColabAccounts> {
  const detachHost = attachAuthHost(input.options, input.host)
  const staticAccounts = new Map(input.options.accounts.map((account) => [account.alias, account]))
  let currentResolved: readonly ResolvedAccount[] = [...input.options.accounts]
  let names = integrationNames(currentResolved)
  const byAlias = new Map(currentResolved.map((account) => [account.alias, account]))
  const servers = new Map(currentResolved.map((account) => [account.alias, accountName(PLUGIN_NAME, account.alias)]))
  const serverToAlias = new Map<string, string>(currentResolved.map((account) => [accountName(PLUGIN_NAME, account.alias), account.alias]))
  const integrationIDs = input.integrationIDs ?? new Map<string, string>()
  for (const [alias, name] of servers) if (!integrationIDs.has(alias)) integrationIDs.set(alias, name)
  const storage = hostStorageOf(ctx)
  const manager: DynamicAccountsManager | undefined =
    storage === undefined
      ? undefined
      : createDynamicAccountsManager(
          {
            integration: ctx.integration,
            mcp: ctx.mcp,
            storage,
          },
          {
            manifest: input.manifest,
            options: input.rawOptions,
            server: () => notebookMcpServer(),
          },
        )
  const problems = input.problems ?? []
  const staticProblems: string[] = [...problems]
  let registration: AccountsRegistration = {
    mechanism: "mcp",
    accounts: currentResolved.map((account) => ({ alias: account.alias, name: accountName(PLUGIN_NAME, account.alias) })),
    problems: [],
  }
  const stopped = new AbortController()
  const attached = new Map<string, { readonly id: string; dispose: () => Promise<void> }>()
  const lastState = new Map<string, { readonly connected: boolean; readonly credentialID?: string }>()
  let queue: Promise<void> = Promise.resolve()
  const runSerialized = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work)
    queue = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  const applyProfiles = (profiles: readonly AccountProfile[]): readonly string[] => {
    const nextResolved: ResolvedAccount[] = []
    const profileProblems: string[] = []
    for (const entry of profiles) {
      const existing = staticAccounts.get(entry.alias)
      if (existing !== undefined) {
        nextResolved.push(existing)
        continue
      }
      try {
        nextResolved.push(resolveDynamicProfile(entry.alias, entry.profile))
      } catch (error) {
        profileProblems.push(`accounts.${entry.alias}: ${messageOf(error)}`)
      }
    }
    currentResolved = nextResolved
    ;(input.options as { accounts: readonly ResolvedAccount[] }).accounts = nextResolved
    names = integrationNames(nextResolved)
    byAlias.clear()
    servers.clear()
    serverToAlias.clear()
    for (const account of nextResolved) {
      const server = accountName(PLUGIN_NAME, account.alias)
      byAlias.set(account.alias, account)
      servers.set(account.alias, server)
      serverToAlias.set(server, account.alias)
      if (!integrationIDs.has(account.alias)) integrationIDs.set(account.alias, server)
    }
    for (const alias of [...integrationIDs.keys()]) {
      if (!byAlias.has(alias)) integrationIDs.delete(alias)
    }
    for (const alias of [...lastState.keys()]) {
      if (!byAlias.has(alias)) lastState.delete(alias)
    }
    input.onAccountsChanged?.()
    return profileProblems
  }

  const setProblems = (next: readonly string[]): void => {
    const merged = [...new Set([...staticProblems, ...next])]
    problems.splice(0, problems.length, ...merged)
  }

  const revoke = async (alias: string): Promise<void> => {
    if (!byAlias.has(alias)) return
    lastState.delete(alias)
    await input.onRevoke?.(alias)
  }

  const serverEntry = async (name: string) => {
    try {
      return (await ctx.mcp.list()).data.find((server) => server.name === name)
    } catch {
      return undefined
    }
  }

  const serverIntegration = async (name: string): Promise<string | undefined> => (await serverEntry(name))?.integrationID

  const genericReturned = async (id: string): Promise<boolean> => {
    try {
      const { data } = await ctx.integration.get({ integrationID: id })
      return data.methods.some((method) => method.type === "oauth" && method.id !== "google")
    } catch {
      return false
    }
  }

  const attach = async (alias: string, name: string): Promise<void> => {
    const account = byAlias.get(alias)
    if (account === undefined || account.mode !== "interactive") return
    const id = await serverIntegration(name)
    if (id === undefined || stopped.signal.aborted) return
    const held = attached.get(alias)
    if (held?.id === id && !(await genericReturned(id))) return
    const method = authMethodsFor(input.options, account, id, names.get(alias) ?? "Colab", input.host, { now: () => Date.now() }, revoke)
    const next = await ctx.integration.transform((raw: unknown) => {
      const editor = raw as IntegrationEditor
      // The host creates the server's integration after setup; the poller retries until it exists.
      if (editor.get(id) === undefined) return
      editor.update(id, (integration) => {
        integration.name = accountLabel(input.manifest.plugin.title, alias)
      })
      for (const listed of editor.method.list(id)) {
        if (listed.type === "oauth" && listed.id !== "google") editor.method.remove(id, listed)
      }
      editor.method.update({ ...method, integrationID: id })
    })
    integrationIDs.set(alias, id)
    const previous = attached.get(alias)
    attached.set(alias, { id, dispose: () => next.dispose() })
    await previous?.dispose().catch(() => undefined)
  }

  const checkAliasConnection = async (alias: string, name: string): Promise<void> => {
    const account = byAlias.get(alias)
    if (account === undefined || account.mode !== "interactive") return
    const entry = await serverEntry(name)
    const connected = entry?.status.status === "connected"
    const id = entry?.integrationID ?? integrationIDs.get(alias)
    const activeConn = id === undefined ? undefined : await input.host.active(id).catch(() => undefined)
    const credentialID = activeConn?.type === "credential" && typeof activeConn.id === "string" && activeConn.id !== "" ? activeConn.id : undefined
    const previous = lastState.get(alias)
    lastState.set(alias, { connected, ...(credentialID === undefined ? {} : { credentialID }) })
    if (previous === undefined) return
    const disconnected = previous.connected && (entry?.status.status === "needs_auth" || !connected)
    const credentialDropped = previous.credentialID !== undefined && credentialID === undefined
    const credentialReplaced = previous.credentialID !== undefined && credentialID !== undefined && previous.credentialID !== credentialID
    if (disconnected || credentialDropped || credentialReplaced) {
      await input.onRevoke?.(alias)
    }
  }

  let checking: Promise<void> | undefined
  let again = false
  const check = async (): Promise<void> => {
    for (const [alias, name] of servers) {
      if (stopped.signal.aborted) return
      try {
        await attach(alias, name)
      } catch (error) {
        const reason = `accounts.${alias}: the Agent Platform MCP server's sign-in could not be attached: ${messageOf(error)}`
        if (!problems.includes(reason)) problems.push(reason)
      }
      await checkAliasConnection(alias, name).catch(() => undefined)
    }
  }
  const schedule = (): Promise<void> => {
    if (checking) {
      again = true
      return checking
    }
    checking = (async () => {
      do {
        again = false
        if (!stopped.signal.aborted) await check().catch(() => undefined)
      } while (again)
    })().finally(() => {
      checking = undefined
    })
    return checking
  }

  const checkDisconnects = async (targetAlias?: string): Promise<void> => {
    if (targetAlias !== undefined) {
      const name = servers.get(targetAlias)
      if (name !== undefined) await checkAliasConnection(targetAlias, name).catch(() => undefined)
      return
    }
    for (const [alias, name] of servers) {
      if (stopped.signal.aborted) return
      await checkAliasConnection(alias, name).catch(() => undefined)
    }
  }

  const syncOnce = async (): Promise<AccountsRegistration> => {
    const reg =
      manager !== undefined
        ? await manager.sync()
        : await registerAccounts(ctx, {
            manifest: input.manifest,
            options: input.rawOptions,
            server: () => notebookMcpServer(),
          })
    registration = reg
    const profileProblems = manager === undefined ? [] : applyProfiles(manager.profiles())
    setProblems([...reg.problems, ...profileProblems])
    // The host may already have the server's integration when a reload registers the accounts; attach before returning.
    await schedule()
    return { ...reg, problems: [...problems] }
  }

  let startup: Promise<void> = Promise.resolve()
  let listen: Promise<void> = Promise.resolve()
  let backgroundStarted = false
  const startBackground = (): void => {
    if (backgroundStarted || stopped.signal.aborted) return
    backgroundStarted = true
    listen = (async () => {
      while (!stopped.signal.aborted) {
        await forEachIntegrationEvent(ctx.event.subscribe, stopped.signal, (event) => {
          const fired = event as { readonly type?: string; readonly data?: { readonly server?: string } }
          if (fired.type === "mcp.status.changed" && fired.data?.server !== undefined) {
            const alias = serverToAlias.get(fired.data.server)
            void checkDisconnects(alias)
            return
          }
          if (fired.type === "credential.updated" || fired.type === "credential.switched") {
            void checkDisconnects()
            return
          }
          void schedule()
        }).catch(() => undefined)
        if (!stopped.signal.aborted) void schedule()
        await wait(MCP_RESUBSCRIBE_MS, stopped.signal)
      }
    })()
    startup = (async () => {
      const until = Date.now() + MCP_STARTUP_WINDOW_MS
      while (!stopped.signal.aborted && Date.now() < until) {
        await schedule()
        await wait(MCP_STARTUP_POLL_MS, stopped.signal)
      }
    })()
  }

  if (input.deferSync !== true) {
    await runSerialized(syncOnce)
    startBackground()
  }

  return {
    get registration() {
      return registration
    },
    integrationIDs,
    profiles: () =>
      manager !== undefined
        ? manager.profiles()
        : currentResolved.map((account) => ({ alias: account.alias, profile: {} })),
    resolvedProfiles: () => currentResolved,
    sync() {
      return runSerialized(async () => {
        if (stopped.signal.aborted) {
          throw new ColabError("UNAVAILABLE", "The account controller has already been disposed.", { next: "Reload the plugin and try again." })
        }
        const reg = await syncOnce()
        startBackground()
        return reg
      })
    },
    add(addInput) {
      return runSerialized(async () => {
        if (stopped.signal.aborted) {
          throw new ColabError("UNAVAILABLE", "The account controller has already been disposed.", { next: "Reload the plugin and try again." })
        }
        if (manager === undefined) {
          throw new ColabError("INPUT_INVALID", "This host does not provide persistent storage for dynamic accounts.", {
            next: "Configure accounts under options.accounts in opencode.json and reload.",
          })
        }
        const requestedAlias = addInput?.alias
        if (requestedAlias === "default") {
          throw new ColabError("INPUT_INVALID", 'Dynamic accounts cannot use the alias "default".', {
            next: "Omit alias or pass a non-default alias.",
          })
        }
        if (addInput?.profile !== undefined) {
          resolveDynamicProfile(requestedAlias ?? "dynamic", addInput.profile)
        }
        const result = await manager.add(addInput)
        if (!result.ok) {
          throw new ColabError("INPUT_INVALID", result.what, { next: result.next })
        }
        const profileProblems = applyProfiles(manager.profiles())
        setProblems([...result.value.problems, ...profileProblems])
        await schedule()
        return strictAddOutput({ ...result.value, problems: [...result.value.problems, ...profileProblems] })
      })
    },
    remove(removeInput) {
      return runSerialized(async () => {
        if (stopped.signal.aborted) {
          throw new ColabError("UNAVAILABLE", "The account controller has already been disposed.", { next: "Reload the plugin and try again." })
        }
        if (manager === undefined) {
          throw new ColabError("INPUT_INVALID", "This host does not provide persistent storage for dynamic accounts.", {
            next: "Remove static accounts from options.accounts in opencode.json and reload.",
          })
        }
        const result = await manager.remove(removeInput)
        if (!result.ok) {
          throw new ColabError("INPUT_INVALID", result.what, { next: result.next })
        }
        const removedAlias = result.value.alias
        const held = attached.get(removedAlias)
        attached.delete(removedAlias)
        await held?.dispose().catch(() => undefined)
        const profileProblems = applyProfiles(manager.profiles())
        setProblems([...result.value.problems, ...profileProblems])
        lastState.delete(removedAlias)
        await input.onRevoke?.(removedAlias)
        return strictRemoveOutput({ ...result.value, problems: [...result.value.problems, ...profileProblems] })
      })
    },
    problems: () => problems,
    revoke,
    async detach() {
      stopped.abort()
      await queue.catch(() => undefined)
      await Promise.allSettled([startup, listen])
      for (const entry of attached.values()) await entry.dispose().catch(() => undefined)
      detachHost()
    },
  }
}

/** The aliases the manifest and options declare, and their resolved profiles. */
export function accountsFor(manifest: Manifest, rawOptions: Readonly<Record<string, unknown>>): readonly ResolvedAccount[] {
  const plan = accountsOf(manifest, rawOptions)
  if (!plan.ok) return []
  return loadOptions(rawOptions).accounts.filter((account) => plan.value.accounts.some((entry) => entry.alias === account.alias))
}

export type { AuthHost, HostConnection, HostCredential }
