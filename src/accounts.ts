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
import { loadOptions, shouldAutoBroker, type Options, type ResolvedAccount } from "./options.js"
import { attachAuthHost, authMethodsFor, integrationNames } from "./provider/auth/index.js"
import type { AuthHost, HostConnection, HostCredential } from "./provider/auth/host.js"
import type { Auth } from "./provider/ports.js"
import { notebookMcpServer } from "./provider/notebook-mcp.js"

/** The profile's fields, each optional so `{}` is a valid profile. */
export const PROFILE_SCHEMA = {
  type: "object",
  description: "One profile per account alias; every field is optional.",
  properties: {
    backend: { type: "string", enum: ["colab", "enterprise"], default: "colab", description: "colab for a consumer runtime, enterprise for Colab Enterprise jobs and schedules." },
    mode: { type: "string", enum: ["interactive", "adc", "token", "broker"], default: "interactive", description: "interactive signs in with Google; broker obtains short-lived tokens from the host connector-token broker; adc uses application default credentials; token reads an environment variable." },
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
  readonly mode: "interactive" | "adc" | "token" | "broker"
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/** Closed allowlist of top-level fields permitted on dynamically added account profiles. */
export const DYNAMIC_ACCOUNT_PROFILE_FIELDS = [
  "access",
  "mode",
  "method",
  "auth",
  "environment",
  "region",
  "accountId",
  "clientId",
  "attribution",
  "features",
  "scopes",
  "oauth",
] as const

/** Closed allowlist of fields permitted inside `profile.oauth` on dynamically added account profiles. */
export const DYNAMIC_OAUTH_FIELDS = ["clientId"] as const

const ALLOWED_DYNAMIC_FIELDS: ReadonlySet<string> = new Set(DYNAMIC_ACCOUNT_PROFILE_FIELDS)
const ALLOWED_DYNAMIC_OAUTH_FIELDS: ReadonlySet<string> = new Set(DYNAMIC_OAUTH_FIELDS)
const ALLOWED_DYNAMIC_MODES: ReadonlySet<string> = new Set(["interactive", "broker"])
const ALLOWED_DYNAMIC_ACCESS: ReadonlySet<string> = new Set(["read", "write"])
const DYNAMIC_ENUM_FIELDS: ReadonlySet<string> = new Set(["method", "auth", "environment", "region"])
const DYNAMIC_IDENTIFIER_FIELDS: ReadonlySet<string> = new Set(["accountId", "clientId"])
const ACCESS_RANK: Readonly<Record<string, number>> = { read: 1, write: 2 }

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/
const URL_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i
const BARE_HOST_PORT_RE = /^\[[^\]]+\](?::\d+)?$|^[a-z0-9.-]+:\d+$/i
const ENV_TEMPLATE_RE = /\{env:|\$\{/i
const IDENTIFIER_BAD_RE = /[/\\?#@\s]/
const SCOPE_BAD_RE = /[/\\?#@\s]|^[a-z][a-z0-9+.-]*:\/\//i
const MAX_IDENTIFIER_LEN = 256
const MAX_SCOPE_LEN = 256
const MAX_LIST_ITEMS = 64

function dynamicIdentifierProblem(value: unknown, where: string): string | undefined {
  if (typeof value !== "string") return `${where}: must be a string identifier`
  if (value.trim().length === 0) return `${where}: must not be empty`
  if (value.length > MAX_IDENTIFIER_LEN) return `${where}: must be at most ${MAX_IDENTIFIER_LEN} characters`
  if (CONTROL_CHARS.test(value)) return `${where}: must not contain control characters`
  if (ENV_TEMPLATE_RE.test(value)) return `${where}: must not reference an environment variable`
  if (URL_SCHEME_RE.test(value) || BARE_HOST_PORT_RE.test(value) || value.includes("://") || IDENTIFIER_BAD_RE.test(value)) {
    return `${where}: must be a plain identifier, not a URL, host, path or address`
  }
  return undefined
}

function dynamicEnumProblem(value: unknown, where: string): string | undefined {
  if (typeof value !== "string") return `${where}: must be a string`
  if (value.trim().length === 0) return `${where}: must not be empty`
  if (CONTROL_CHARS.test(value)) return `${where}: must not contain control characters`
  if (ENV_TEMPLATE_RE.test(value)) return `${where}: must not reference an environment variable`
  if (value.includes("://") || value.includes("/") || value.includes("\\")) {
    return `${where}: must be a fixed option name, not a URL or path`
  }
  return undefined
}

function dynamicScopeProblem(value: unknown, where: string): string | undefined {
  if (typeof value !== "string") return `${where}: must be a string`
  if (value.trim().length === 0) return `${where}: must not be empty`
  if (value.length > MAX_SCOPE_LEN) return `${where}: must be at most ${MAX_SCOPE_LEN} characters`
  if (CONTROL_CHARS.test(value)) return `${where}: must not contain control characters`
  if (ENV_TEMPLATE_RE.test(value)) return `${where}: must not reference an environment variable`
  if (SCOPE_BAD_RE.test(value)) return `${where}: must be a plain scope name, not a URL or path`
  return undefined
}

/** Validate a dynamic account profile against the closed allowlist and the first account's access ceiling. */
export function dynamicAccountProfileProblems(
  profile: Readonly<Record<string, unknown>>,
  baseAccount?: Pick<ResolvedAccount, "access"> & { readonly scopes?: readonly string[] | undefined },
  prefix = "profile",
): string[] {
  const problems: string[] = []
  for (const key of Object.keys(profile)) {
    if (!ALLOWED_DYNAMIC_FIELDS.has(key)) {
      problems.push(`${prefix}.${key}: is not allowed on a dynamically added account`)
      continue
    }
    const value = profile[key]
    if (value === undefined) continue
    if (key === "mode") {
      if (typeof value !== "string" || !ALLOWED_DYNAMIC_MODES.has(value)) {
        problems.push(`${prefix}.mode: must be "interactive" or "broker" on a dynamically added account`)
      }
      continue
    }
    if (key === "access") {
      if (typeof value !== "string" || !ALLOWED_DYNAMIC_ACCESS.has(value)) {
        problems.push(`${prefix}.access: must be "read" or "write"`)
      }
      continue
    }
    if (key === "oauth") {
      if (!isPlainObject(value)) {
        problems.push(`${prefix}.oauth: must be a plain object`)
        continue
      }
      for (const oauthKey of Object.keys(value)) {
        if (!ALLOWED_DYNAMIC_OAUTH_FIELDS.has(oauthKey)) {
          problems.push(`${prefix}.oauth.${oauthKey}: is not allowed on a dynamically added account`)
          continue
        }
        const oauthValue = value[oauthKey]
        if (oauthValue !== undefined) {
          const issue = dynamicIdentifierProblem(oauthValue, `${prefix}.oauth.${oauthKey}`)
          if (issue !== undefined) problems.push(issue)
        }
      }
      continue
    }
    if (key === "attribution") {
      if (typeof value !== "boolean") problems.push(`${prefix}.attribution: must be a boolean`)
      continue
    }
    if (DYNAMIC_IDENTIFIER_FIELDS.has(key)) {
      const issue = dynamicIdentifierProblem(value, `${prefix}.${key}`)
      if (issue !== undefined) problems.push(issue)
      continue
    }
    if (DYNAMIC_ENUM_FIELDS.has(key)) {
      const issue = dynamicEnumProblem(value, `${prefix}.${key}`)
      if (issue !== undefined) problems.push(issue)
      continue
    }
    if (key === "features") {
      if (Array.isArray(value)) {
        if (value.length > MAX_LIST_ITEMS) {
          problems.push(`${prefix}.features: must contain at most ${MAX_LIST_ITEMS} items`)
          continue
        }
        for (let i = 0; i < value.length; i += 1) {
          const issue = dynamicIdentifierProblem(value[i], `${prefix}.features[${i}]`)
          if (issue !== undefined) problems.push(issue)
        }
      } else if (isPlainObject(value)) {
        for (const [featureKey, featureVal] of Object.entries(value)) {
          if (typeof featureVal !== "boolean") {
            problems.push(`${prefix}.features.${featureKey}: must be a boolean`)
          }
        }
      } else {
        problems.push(`${prefix}.features: must be an array of feature names or a map of booleans`)
      }
      continue
    }
    if (key === "scopes") {
      if (!Array.isArray(value)) {
        problems.push(`${prefix}.scopes: must be an array of scope names`)
        continue
      }
      if (value.length > MAX_LIST_ITEMS) {
        problems.push(`${prefix}.scopes: must contain at most ${MAX_LIST_ITEMS} items`)
        continue
      }
      const allowedScopes = baseAccount !== undefined ? new Set(baseAccount.scopes ?? []) : undefined
      for (let i = 0; i < value.length; i += 1) {
        const issue = dynamicScopeProblem(value[i], `${prefix}.scopes[${i}]`)
        if (issue !== undefined) problems.push(issue)
        else if (allowedScopes !== undefined && !allowedScopes.has(value[i] as string)) {
          problems.push(`${prefix}.scopes: "${value[i] as string}" exceeds the scopes allowed on the first account`)
        }
      }
    }
  }
  const requestedAccess = profile.access
  if (typeof requestedAccess === "string" && ALLOWED_DYNAMIC_ACCESS.has(requestedAccess) && baseAccount !== undefined) {
    const requestedRank = ACCESS_RANK[requestedAccess]
    const baseRank = ACCESS_RANK[baseAccount.access]
    if (requestedRank !== undefined && baseRank !== undefined && requestedRank > baseRank) {
      problems.push(`${prefix}.access: "${requestedAccess}" exceeds the rights of the first account ("${baseAccount.access}")`)
    }
  }
  return problems
}

function resolveDynamicProfile(
  alias: string,
  raw: unknown,
  baseAccount: (Pick<ResolvedAccount, "access"> & { readonly scopes?: readonly string[] | undefined; readonly drive?: boolean | undefined }) | undefined,
  rawOptions: Readonly<Record<string, unknown>>,
): ResolvedAccount {
  const stripped: Record<string, unknown> = {}
  if (isPlainObject(raw)) {
    for (const [key, value] of Object.entries(raw)) {
      if (value !== undefined) Object.defineProperty(stripped, key, { value, enumerable: true, writable: true, configurable: true })
    }
  } else if (raw !== undefined) {
    throw new ColabError("INPUT_INVALID", `Dynamic account profile for "${alias}" must be an object.`, {
      next: "Pass a valid Colab account profile object or omit profile.",
    })
  }
  const policyProblems = dynamicAccountProfileProblems(stripped, baseAccount)
  if (policyProblems.length > 0) {
    throw new ColabError("INPUT_INVALID", `Dynamic account profile for "${alias}" is invalid: ${policyProblems[0]}.`, {
      next: "Pass only allowed dynamic account profile fields with access within the first account ceiling.",
    })
  }
  const explicitMode = stripped.mode as "interactive" | "broker" | undefined
  const mode = explicitMode ?? (shouldAutoBroker(stripped, rawOptions) ? "broker" : "interactive")
  const explicitAccess = stripped.access as "read" | "write" | undefined
  const access = explicitAccess ?? baseAccount?.access ?? "read"
  const region = typeof stripped.region === "string" ? stripped.region : undefined
  const scopes = Array.isArray(stripped.scopes)
    ? (stripped.scopes as string[])
    : baseAccount?.scopes !== undefined
      ? [...baseAccount.scopes]
      : undefined
  return {
    alias,
    backend: "colab",
    mode,
    access,
    drive: baseAccount?.drive ?? false,
    runAsUser: false,
    ...(region !== undefined ? { region } : {}),
    ...(scopes !== undefined ? { scopes } : {}),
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
  auth?: Pick<Auth, "scopes">,
): Promise<AccountListEntry> {
  const server = accountName(PLUGIN_NAME, profile.alias)
  const listed = await ctx.mcp.list().catch(() => ({ data: [] }))
  const entry = listed.data.find((candidate) => candidate.name === server)
  const mcpIntegrationID = typeof entry?.integrationID === "string" && entry.integrationID !== "" ? entry.integrationID : undefined
  const integrationID = mcpIntegrationID ?? integrationIDs.get(profile.alias)
  if (profile.mode !== "interactive") {
    const active =
      profile.mode === "broker"
        ? auth !== undefined && (await auth.scopes(profile.alias).catch(() => [])).length > 0
        : profile.mode === "token"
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
  const firstAccount = input.options.accounts[0]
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
  let lastRegProblems: string[] = []
  const attachProblems = new Map<string, string>()
  const aliasEpochs = new Map<string, number>()
  const removingAliases = new Set<string>()
  const bumpAliasEpoch = (alias: string): void => {
    aliasEpochs.set(alias, (aliasEpochs.get(alias) ?? 0) + 1)
  }
  const isAliasLive = (alias: string, account: ResolvedAccount, epoch: number): boolean =>
    !stopped.signal.aborted &&
    !removingAliases.has(alias) &&
    byAlias.get(alias) === account &&
    (aliasEpochs.get(alias) ?? 0) === epoch
  const inFlightChecks = new Set<Promise<void>>()
  const trackCheck = (task: Promise<void>): void => {
    const tracked = task.catch(() => undefined).finally(() => {
      inFlightChecks.delete(tracked)
    })
    inFlightChecks.add(tracked)
  }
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

  const applyProfiles = (profiles: readonly AccountProfile[], notify = true): readonly string[] => {
    const previousByAlias = new Map(byAlias)
    const nextResolved: ResolvedAccount[] = []
    const profileProblems: string[] = []
    for (const entry of profiles) {
      const existing = staticAccounts.get(entry.alias)
      if (existing !== undefined) {
        nextResolved.push(existing)
        continue
      }
      try {
        const resolved = resolveDynamicProfile(entry.alias, entry.profile, firstAccount, input.rawOptions)
        const previous = previousByAlias.get(entry.alias)
        // Preserve unaffected sibling references so their attach/check epochs stay intact across add/remove.
        if (previous !== undefined && JSON.stringify(previous) === JSON.stringify(resolved)) {
          nextResolved.push(previous)
        } else {
          nextResolved.push(resolved)
        }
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
      if (previousByAlias.get(account.alias) !== account) bumpAliasEpoch(account.alias)
      if (!integrationIDs.has(account.alias)) integrationIDs.set(account.alias, server)
    }
    for (const alias of previousByAlias.keys()) {
      if (!byAlias.has(alias)) bumpAliasEpoch(alias)
    }
    for (const alias of [...integrationIDs.keys()]) {
      if (!byAlias.has(alias)) integrationIDs.delete(alias)
    }
    for (const alias of [...lastState.keys()]) {
      if (!byAlias.has(alias)) lastState.delete(alias)
    }
    for (const alias of [...attachProblems.keys()]) {
      if (!byAlias.has(alias)) attachProblems.delete(alias)
    }
    if (notify) input.onAccountsChanged?.()
    return profileProblems
  }

  const setProblems = (next: readonly string[]): void => {
    lastRegProblems = [...next]
    const merged = [...new Set([...staticProblems, ...lastRegProblems, ...attachProblems.values()])]
    problems.splice(0, problems.length, ...merged)
  }

  const refreshProblems = (): void => {
    const merged = [...new Set([...staticProblems, ...lastRegProblems, ...attachProblems.values()])]
    problems.splice(0, problems.length, ...merged)
  }

  const revoke = async (alias: string): Promise<void> => {
    if (!byAlias.has(alias) || removingAliases.has(alias)) return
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
    const epoch = aliasEpochs.get(alias) ?? 0
    const id = await serverIntegration(name)
    if (id === undefined || !isAliasLive(alias, account, epoch)) return
    const held = attached.get(alias)
    if (held?.id === id) {
      const returned = await genericReturned(id)
      if (!isAliasLive(alias, account, epoch) || !returned) return
    }
    if (!isAliasLive(alias, account, epoch)) return
    const method = authMethodsFor(input.options, account, id, names.get(alias) ?? "Colab", input.host, { now: () => Date.now() }, revoke)
    let applied = false
    const next = await ctx.integration.transform((raw: unknown) => {
      if (!isAliasLive(alias, account, epoch)) return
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
      applied = true
    })
    if (!isAliasLive(alias, account, epoch)) {
      await next.dispose().catch(() => undefined)
      return
    }
    if (!applied) {
      await next.dispose().catch(() => undefined)
      return
    }
    attachProblems.delete(alias)
    refreshProblems()
    integrationIDs.set(alias, id)
    const previous = attached.get(alias)
    attached.set(alias, { id, dispose: () => next.dispose() })
    await previous?.dispose().catch(() => undefined)
  }

  const checkAliasConnection = async (alias: string, name: string): Promise<void> => {
    const account = byAlias.get(alias)
    if (account === undefined || account.mode !== "interactive") return
    const epoch = aliasEpochs.get(alias) ?? 0
    const entry = await serverEntry(name)
    if (!isAliasLive(alias, account, epoch)) return
    const connected = entry?.status.status === "connected"
    const id = entry?.integrationID ?? integrationIDs.get(alias)
    const activeConn = id === undefined ? undefined : await input.host.active(id).catch(() => undefined)
    if (!isAliasLive(alias, account, epoch)) return
    const credentialID = activeConn?.type === "credential" && typeof activeConn.id === "string" && activeConn.id !== "" ? activeConn.id : undefined
    const previous = lastState.get(alias)
    lastState.set(alias, { connected, ...(credentialID === undefined ? {} : { credentialID }) })
    if (previous === undefined) return
    const disconnected = previous.connected && (entry?.status.status === "needs_auth" || !connected)
    const credentialDropped = previous.credentialID !== undefined && credentialID === undefined
    const credentialReplaced = previous.credentialID !== undefined && credentialID !== undefined && previous.credentialID !== credentialID
    if (disconnected || credentialDropped || credentialReplaced) {
      await input.onRevoke?.(alias)
      return
    }
    const becameConnected = (!previous.connected && connected) || (previous.credentialID === undefined && credentialID !== undefined)
    if (becameConnected) {
      input.onAccountsChanged?.()
    }
  }

  let checking: Promise<void> | undefined
  let again = false
  const check = async (): Promise<void> => {
    for (const [alias, name] of [...servers.entries()]) {
      if (stopped.signal.aborted) return
      const epoch = aliasEpochs.get(alias) ?? 0
      try {
        await attach(alias, name)
      } catch (error) {
        if (!stopped.signal.aborted && !removingAliases.has(alias) && byAlias.has(alias) && (aliasEpochs.get(alias) ?? 0) === epoch) {
          attachProblems.set(alias, `accounts.${alias}: the Agent Platform MCP server's sign-in could not be attached: ${messageOf(error)}`)
          refreshProblems()
        }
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
    for (const [alias, name] of [...servers.entries()]) {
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
            trackCheck(checkDisconnects(alias))
            return
          }
          if (fired.type === "credential.updated" || fired.type === "credential.switched") {
            trackCheck(checkDisconnects())
            return
          }
          trackCheck(schedule())
        }).catch(() => undefined)
        if (!stopped.signal.aborted) trackCheck(schedule())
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
    profiles: () => {
      if (manager !== undefined) return manager.profiles()
      const rawAccounts = isPlainObject(input.rawOptions["accounts"]) ? (input.rawOptions["accounts"] as Record<string, unknown>) : undefined
      return currentResolved.map((account) => {
        const rawProfile = rawAccounts !== undefined && Object.hasOwn(rawAccounts, account.alias) ? rawAccounts[account.alias] : undefined
        return { alias: account.alias, profile: isPlainObject(rawProfile) ? rawProfile : {} }
      })
    },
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
          resolveDynamicProfile(requestedAlias ?? "dynamic", addInput.profile, firstAccount, input.rawOptions)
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
        const targetAlias = typeof removeInput?.alias === "string" && !staticAccounts.has(removeInput.alias) ? removeInput.alias : undefined
        let removedAlias: string | undefined
        if (targetAlias !== undefined) {
          removingAliases.add(targetAlias)
          bumpAliasEpoch(targetAlias)
        }
        try {
          const result = await manager.remove(removeInput)
          if (!result.ok) {
            const code = result.code === "ACCOUNT_UNKNOWN" ? "ACCOUNT_UNKNOWN" : "INPUT_INVALID"
            throw new ColabError(code, result.what, { next: result.next })
          }
          removedAlias = result.value.alias
          removingAliases.add(removedAlias)
          bumpAliasEpoch(removedAlias)
          // Clear byAlias/servers before awaiting disposal so no concurrent check sees the removed alias as live.
          const profileProblems = applyProfiles(manager.profiles(), false)
          const held = attached.get(removedAlias)
          attached.delete(removedAlias)
          await held?.dispose().catch(() => undefined)
          setProblems([...result.value.problems, ...profileProblems])
          lastState.delete(removedAlias)
          await input.onRevoke?.(removedAlias)
          return strictRemoveOutput({ ...result.value, problems: [...result.value.problems, ...profileProblems] })
        } finally {
          if (targetAlias !== undefined) removingAliases.delete(targetAlias)
          if (removedAlias !== undefined && removedAlias !== targetAlias) removingAliases.delete(removedAlias)
        }
      })
    },
    problems: () => problems,
    revoke,
    async detach() {
      stopped.abort()
      await queue.catch(() => undefined)
      await Promise.allSettled([startup, listen])
      await Promise.allSettled([...inFlightChecks])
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
