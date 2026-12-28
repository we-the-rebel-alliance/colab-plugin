import { connectorToken } from "@we-the-rebel-alliance/plugin-contract/credentials"
import { ColabError } from "../../domain/errors.js"
import type { ResolvedAccount } from "../../options.js"
import { hasHostBroker } from "./broker-detect.js"
import {
  BROKER_DISCONNECTED_NEXT,
  BROKER_NOT_CONFIGURED_MESSAGE,
  BROKER_RATE_LIMITED_NEXT,
} from "./host.js"
import { accountScopes, SCOPES } from "./scopes.js"

export {
  BROKER_DISCONNECTED_NEXT,
  BROKER_NOT_CONFIGURED_MESSAGE,
  BROKER_RATE_LIMITED_NEXT,
  hasHostBroker,
}

/**
 * Host-neutral connector-token broker client for `mode: "broker"` Google Colab accounts.
 *
 * Delegates token resolution to `@we-the-rebel-alliance/plugin-contract/credentials`'s `connectorToken("colab", options)`.
 * Cached only in memory until `expiresAtMs - 30s` and never persisted to disk.
 */

export const COLAB_CONNECTOR_KIND = "colab" as const
export const REFRESH_MARGIN_MS = 30_000
const MAX_CACHED_KEYS = 512

const BROKER_RATE_LIMIT_PATTERNS = [
  /\b(?:answered|status|http)\s*[:=]?\s*429\b/iu,
  /\brate\s*[- ]?limit(?:ed|\s+reached|\s+exceeded)\b/iu,
  /\bhourly host token ceiling\s+(?:reached|exceeded)\b/iu,
] as const

const BROKER_UNCONFIGURED_PATTERNS = [
  /\bnot\s+configured\b/iu,
  /\bnot\s+set\s+up\b/iu,
  /\bno\s+connector\s+configured\b/iu,
  /\bconnector\s+(?:is\s+)?not\s+(?:configured|enabled|registered|set\s+up)\b/iu,
  /\bno\s+oauth\s+client\s+configured\b/iu,
  /\bmissing\s+(?:oauth\s+)?client\b/iu,
  /\bunknown\s+connector\b/iu,
  /\b(?:connector_)?not_configured\b/iu,
  /\bclient_not_configured\b/iu,
] as const

const BROKER_404_PATTERN = /\b(?:answered|status|http)\s*[:=]?\s*404\b/iu

/** True when a connector-token broker failure represents a rate limit or HTTP 429 response. */
export function isBrokerRateLimited(code: string, what: string): boolean {
  if (code === "RATE_LIMITED") return true
  if (code !== "UNAVAILABLE") return false
  return BROKER_RATE_LIMIT_PATTERNS.some((pattern) => pattern.test(what))
}

/** True when a connector-token broker failure indicates the administrator has not configured the Google Colab connector. */
export function isBrokerConnectorUnconfigured(code: string, what: string): boolean {
  if ((code === "UNAVAILABLE" || code === "PERMISSION_DENIED") && BROKER_404_PATTERN.test(what)) return true
  if (code !== "NEEDS_SIGN_IN" && code !== "PERMISSION_DENIED" && code !== "UNAVAILABLE") return false
  return BROKER_UNCONFIGURED_PATTERNS.some((pattern) => pattern.test(what))
}

export interface BrokerCredential {
  readonly access: string
  readonly grantedScopes: readonly string[]
  readonly scopesReported: boolean
  readonly email?: string
  readonly domain?: string
  readonly expiresAtMs?: number
}

export interface BrokerCallOptions {
  readonly forceRefresh?: boolean
  readonly sessionID?: string
  readonly scopes?: readonly string[]
}

interface BrokerResolveOptions {
  readonly sessionID?: string
  readonly scopes?: readonly string[]
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly fetch?: typeof globalThis.fetch
  readonly now?: () => number
  readonly forceRefresh?: boolean
}

interface CachedBrokerEntry {
  readonly alias: string
  readonly sessionKey: string
  readonly credential: BrokerCredential
}

function normalizeScopeList(scopes: readonly string[]): string[] {
  return [...new Set(scopes.map((entry) => entry.trim()).filter((entry) => entry !== ""))].sort()
}

/**
 * Canonical Google OAuth scope list requested from the connector-token broker for one account and call.
 *
 * - Consumer read (`drive: false`): `["openid", userinfo.email, colaboratory.readonly]`
 * - Consumer read (`drive: true`): adds `drive.file`
 * - Consumer write: replaces `colaboratory.readonly` with `colaboratory` (plus `drive.file` when `drive: true`)
 * - Enterprise: `["openid", userinfo.email, cloud-platform]`
 */
export function brokerScopesFor(
  account: Pick<ResolvedAccount, "backend" | "drive" | "access" | "scopes">,
  requestedScopes: readonly string[] = [],
): string[] {
  if (account.backend === "enterprise") {
    return accountScopes(
      {
        backend: "enterprise",
        access: "read",
        ...(account.scopes !== undefined ? { scopes: account.scopes } : {}),
      },
      "read",
    )
  }
  const level =
    account.access === "read"
      ? "read"
      : requestedScopes.length === 0
        ? account.access
        : requestedScopes.includes(SCOPES.colaboratory)
          ? "write"
          : "read"
  return accountScopes(
    {
      backend: "colab",
      access: level,
      drive: account.drive,
      ...(account.scopes !== undefined ? { scopes: account.scopes } : {}),
    },
    level,
  )
}

function normalizeExpiryMs(
  expiresAt: number | undefined,
  expiresIn: number | undefined,
  nowMs: number,
): number | undefined {
  if (expiresAt !== undefined && Number.isFinite(expiresAt)) {
    return expiresAt > 1e12 ? expiresAt : expiresAt * 1000
  }
  if (expiresIn !== undefined && Number.isFinite(expiresIn)) {
    return nowMs + Math.max(0, Math.floor(expiresIn)) * 1000
  }
  return undefined
}

function brokerCacheKey(alias: string, scopeList: readonly string[], sessionKey: string): string {
  return JSON.stringify([alias, scopeList, sessionKey])
}

/** Resolve one short-lived Google Colab credential from `plugin-contract`'s `connectorToken("colab", ...)`. */
async function resolveBrokerCredential(
  alias: string,
  account: Pick<ResolvedAccount, "backend" | "drive" | "access" | "scopes">,
  options: BrokerResolveOptions = {},
  signal?: AbortSignal,
): Promise<BrokerCredential> {
  const env = options.env ?? process.env
  const now = options.now ?? Date.now
  const scopes = brokerScopesFor(account, options.scopes ?? [])
  const scope = scopes.length > 0 ? scopes.join(" ") : undefined

  const result = await connectorToken(COLAB_CONNECTOR_KIND, {
    account: alias,
    ...(options.sessionID !== undefined && options.sessionID !== "" ? { sessionID: options.sessionID } : {}),
    ...(scope !== undefined ? { scope } : {}),
    scopes,
    env,
    ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
    ...(options.forceRefresh === true ? { forceRefresh: true } : {}),
    ...(signal !== undefined ? { signal } : {}),
  })

  if (!result.ok) {
    if (signal?.aborted) {
      throw new ColabError("CANCELLED", result.what || "The request was cancelled.", { next: result.next || "Retry when ready." })
    }
    if (isBrokerRateLimited(result.code, result.what)) {
      const what =
        result.what.replace(/[.\s]+$/u, "").trim() ||
        `The host connector-token broker rate limit was reached for "${alias}"`
      throw new ColabError("RATE_LIMITED", what, { next: BROKER_RATE_LIMITED_NEXT })
    }
    if (isBrokerConnectorUnconfigured(result.code, result.what)) {
      throw new ColabError("AUTH_REQUIRED", BROKER_NOT_CONFIGURED_MESSAGE, {
        reason: "broker-not-configured",
        next: BROKER_NOT_CONFIGURED_MESSAGE,
      })
    }
    if (result.code === "NEEDS_SIGN_IN") {
      const what =
        result.what.replace(/[.\s]+$/u, "").trim() ||
        `The Colab account "${alias}" is not authorised in the host connector-token broker`
      const next = result.next.trim() !== "" ? result.next : BROKER_DISCONNECTED_NEXT
      throw new ColabError("AUTH_REQUIRED", what, { next })
    }
    if (result.code === "PERMISSION_DENIED") {
      throw new ColabError("PERMISSION_DENIED", result.what, { next: result.next })
    }
    if (result.code === "INPUT_INVALID") {
      throw new ColabError("INPUT_INVALID", result.what, { next: result.next })
    }
    throw new ColabError("UNAVAILABLE", result.what, { next: result.next })
  }

  const expiresAtMs = normalizeExpiryMs(result.value.expiresAt, result.value.expiresIn, now())
  const scopesReported = result.value.grantedScopes !== undefined
  const grantedScopes =
    result.value.grantedScopes !== undefined ? [...result.value.grantedScopes] : []

  return {
    access: result.value.accessToken,
    grantedScopes,
    scopesReported,
    ...(result.value.email !== undefined ? { email: result.value.email } : {}),
    ...(result.value.domain !== undefined ? { domain: result.value.domain } : {}),
    ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
  }
}

export interface BrokerCredentialCache {
  (
    alias: string,
    account: Pick<ResolvedAccount, "backend" | "drive" | "access" | "scopes">,
    signal?: AbortSignal,
    callOptions?: BrokerCallOptions,
  ): Promise<BrokerCredential>
  invalidate(alias: string, sessionID?: string, scopes?: readonly string[]): void
  peekScopes(alias: string, sessionID?: string): readonly string[]
}

/** In-memory cache of short-lived broker credentials keyed injectively by `(alias, scopeList, sessionKey)`. */
export function createBrokerCredentialCache(options: {
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly fetch?: typeof globalThis.fetch
  readonly now?: () => number
} = {}): BrokerCredentialCache {
  const cache = new Map<string, CachedBrokerEntry>()
  const invalidated = new Set<string>()
  const aliasGeneration = new Map<string, number>()
  const keyGeneration = new Map<string, number>()
  const inFlight = new Map<string, number>()
  const keyAliasRefreshedGen = new Map<string, number>()
  const entryMeta = new Map<string, { readonly alias: string; readonly sessionKey: string }>()
  const now = options.now ?? Date.now

  const isFresh = (credential: BrokerCredential, ts: number): boolean =>
    credential.expiresAtMs === undefined || ts + REFRESH_MARGIN_MS < credential.expiresAtMs

  const markInvalidated = (key: string): void => {
    invalidated.delete(key)
    invalidated.add(key)
    if (invalidated.size > MAX_CACHED_KEYS) {
      for (const oldest of invalidated) {
        if (!inFlight.has(oldest)) {
          invalidated.delete(oldest)
          cleanupMeta(oldest)
          if (invalidated.size <= MAX_CACHED_KEYS) break
        }
      }
    }
  }

  const cleanupMeta = (key: string): void => {
    if (!cache.has(key) && !inFlight.has(key) && !invalidated.has(key) && !keyAliasRefreshedGen.has(key)) {
      entryMeta.delete(key)
    }
  }

  const pruneCache = (ts: number): void => {
    if (cache.size <= MAX_CACHED_KEYS) return
    for (const [k, entry] of cache) {
      if (entry.credential.expiresAtMs !== undefined && !isFresh(entry.credential, ts)) {
        cache.delete(k)
        cleanupMeta(k)
      }
    }
    while (cache.size > MAX_CACHED_KEYS) {
      const oldest = cache.keys().next().value
      if (oldest === undefined) break
      cache.delete(oldest)
      cleanupMeta(oldest)
    }
  }

  const resolve = async (
    alias: string,
    account: Pick<ResolvedAccount, "backend" | "drive" | "access" | "scopes">,
    signal?: AbortSignal,
    callOptions?: BrokerCallOptions,
  ): Promise<BrokerCredential> => {
    const sessionID =
      callOptions?.sessionID !== undefined && callOptions.sessionID !== ""
        ? callOptions.sessionID
        : undefined
    const sessionKey = sessionID ?? ""
    const canonicalScopes = brokerScopesFor(account, callOptions?.scopes ?? [])
    const scopeKey = normalizeScopeList(canonicalScopes)
    const key = brokerCacheKey(alias, scopeKey, sessionKey)
    entryMeta.set(key, { alias, sessionKey })

    const startAliasGen = aliasGeneration.get(alias) ?? 0
    const existingKeyGen = keyGeneration.get(key) ?? 0
    const startKeyGen = callOptions?.forceRefresh === true ? existingKeyGen + 1 : existingKeyGen
    if (callOptions?.forceRefresh === true) {
      keyGeneration.set(key, startKeyGen)
      markInvalidated(key)
    }

    const aliasInvalidatedForKey = (keyAliasRefreshedGen.get(key) ?? 0) < startAliasGen
    const explicitForce =
      callOptions?.forceRefresh === true || invalidated.has(key) || aliasInvalidatedForKey
    const cached = cache.get(key)
    let renewingExpiring = false
    if (explicitForce) {
      cache.delete(key)
    } else if (cached !== undefined) {
      if (isFresh(cached.credential, now())) {
        return cached.credential
      }
      cache.delete(key)
      renewingExpiring = true
    }

    const forceRefresh = explicitForce || renewingExpiring
    inFlight.set(key, (inFlight.get(key) ?? 0) + 1)
    try {
      const fresh = await resolveBrokerCredential(
        alias,
        account,
        {
          ...(sessionID !== undefined ? { sessionID } : {}),
          scopes: canonicalScopes,
          ...(options.env !== undefined ? { env: options.env } : {}),
          ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
          ...(forceRefresh ? { forceRefresh: true } : {}),
          now,
        },
        signal,
      )
      const stillCurrent =
        !signal?.aborted &&
        (aliasGeneration.get(alias) ?? 0) === startAliasGen &&
        (keyGeneration.get(key) ?? 0) === startKeyGen
      if (stillCurrent) {
        invalidated.delete(key)
        if (startAliasGen > 0) {
          keyAliasRefreshedGen.delete(key)
          keyAliasRefreshedGen.set(key, startAliasGen)
          if (keyAliasRefreshedGen.size > MAX_CACHED_KEYS) {
            const oldest = keyAliasRefreshedGen.keys().next().value
            if (oldest !== undefined) {
              keyAliasRefreshedGen.delete(oldest)
              if (!cache.has(oldest) && !invalidated.has(oldest) && !inFlight.has(oldest)) {
                entryMeta.delete(oldest)
              }
            }
          }
        }
        const ts = now()
        if (fresh.expiresAtMs !== undefined && isFresh(fresh, ts)) {
          cache.delete(key)
          cache.set(key, { alias, sessionKey, credential: fresh })
          pruneCache(ts)
        } else {
          cache.delete(key)
        }
      }
      return fresh
    } finally {
      const remaining = (inFlight.get(key) ?? 1) - 1
      if (remaining <= 0) {
        inFlight.delete(key)
        keyGeneration.delete(key)
        if (!cache.has(key) && !invalidated.has(key) && !keyAliasRefreshedGen.has(key)) {
          entryMeta.delete(key)
        }
      } else {
        inFlight.set(key, remaining)
      }
    }
  }

  return Object.assign(resolve, {
    invalidate(alias: string, sessionID?: string, scopes?: readonly string[]) {
      if (sessionID !== undefined && sessionID !== "") {
        if (scopes !== undefined && scopes.length > 0) {
          const key = brokerCacheKey(alias, normalizeScopeList(scopes), sessionID)
          if (inFlight.has(key)) keyGeneration.set(key, (keyGeneration.get(key) ?? 0) + 1)
          cache.delete(key)
          markInvalidated(key)
          entryMeta.set(key, { alias, sessionKey: sessionID })
          return
        }
        const matched = new Set<string>()
        for (const [key, meta] of entryMeta) {
          if (meta.alias === alias && meta.sessionKey === sessionID) matched.add(key)
        }
        for (const key of matched) {
          if (inFlight.has(key)) keyGeneration.set(key, (keyGeneration.get(key) ?? 0) + 1)
          cache.delete(key)
          markInvalidated(key)
        }
        return
      }
      aliasGeneration.set(alias, (aliasGeneration.get(alias) ?? 0) + 1)
      for (const [key, meta] of [...entryMeta]) {
        if (meta.alias !== alias) continue
        cache.delete(key)
        invalidated.delete(key)
        keyAliasRefreshedGen.delete(key)
        if (!inFlight.has(key)) {
          keyGeneration.delete(key)
          entryMeta.delete(key)
        }
      }
    },
    peekScopes(alias: string, sessionID?: string): readonly string[] {
      const ts = now()
      const wantedSession = sessionID !== undefined && sessionID !== "" ? sessionID : undefined
      let found: readonly string[] = []
      for (const entry of cache.values()) {
        if (entry.alias !== alias) continue
        if (wantedSession !== undefined && entry.sessionKey !== wantedSession) continue
        if (!isFresh(entry.credential, ts)) continue
        found = entry.credential.grantedScopes
      }
      return found
    },
  })
}
