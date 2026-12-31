/**
 * The `Auth` port (src/provider/ports.ts): one account's credential, per mode.
 *
 * - `interactive`: the credential OpenCode stores for `colab-<alias>`, refreshed when it is about to expire, with the
 *   stored grant checked against the scopes the call needs before any request leaves the machine.
 * - `broker`: short-lived access tokens issued by the host connector-token broker (`connectorToken("colab", ...)`),
 *   cached only in memory until 30 seconds before expiry.
 * - `adc`: an Enterprise account's Application Default Credentials, impersonating `impersonate` when set (design §4).
 * - `token`: the value of the environment variable `tokenEnv`; no refresh, and nothing proves whose token it is, so
 *   `identity()` is undefined for it (src/provider/ports.ts).
 *
 * No token, refresh token or client secret is logged, returned in an error or put in an event; messages are built from
 * codes and account aliases, and every unexpected text goes through `redact`.
 */
import type { Auth, AuthTokenOptions, Clock, Identity } from "../ports.js"
import { resolveAccount, type Options, type ResolvedAccount } from "../../options.js"
import { ColabError } from "../../domain/errors.js"
import { RegisterError } from "@we-the-rebel-alliance/plugin-contract/register"
import { BROKER_DISCONNECTED_NEXT, createBrokerCredentialCache, type BrokerCredential, type BrokerCredentialCache } from "./broker.js"
import { integrationIdFor, integrationNames } from "./form.js"
import { refreshGoogle, type OAuthCredential } from "./google.js"
import { activeCredential, hostFor, reportNeedsSignIn, serverNameFor, signInNextStep, signInRequired, type AuthHost } from "./host.js"
import { readSignIn } from "./credential.js"
import { missingScopes, SCOPES } from "./scopes.js"
import { adcIdentity, adcToken, isManagedHost, type AdcEnvironment, type AdcToken } from "./adc.js"

export interface GoogleAuthEnvironment extends AdcEnvironment {
  readonly options: Options
  readonly clock: Clock
  /** A test's host; production attaches it through `attachAuthHost` (`host.ts`). */
  readonly host?: AuthHost
  /** alias → the integration that holds its sign-in: the Agent Platform server's integration, once the host has made it. */
  readonly integrationIDs?: ReadonlyMap<string, string>
}

/** A token is refreshed this long before it expires, so a call cannot start with one that dies in flight. */
const REFRESH_SKEW_MS = 30_000

/** One refreshed credential, bound to the host credential it came from and its own rotated copy. */
interface RefreshedCredential {
  readonly sourceKey: string
  readonly credentialKey: string
  readonly credential: OAuthCredential
}

/** The stable token fields that identify a host or refreshed credential without comparing display metadata. */
const credentialKey = (credential: OAuthCredential): string =>
  JSON.stringify([credential.methodID, credential.refresh, credential.access, credential.expires])

export class GoogleAuth implements Auth {
  private readonly refreshed = new Map<string, RefreshedCredential>()
  private readonly adcTokens = new Map<string, AdcToken>()
  private readonly broker: BrokerCredentialCache

  constructor(private readonly environment: GoogleAuthEnvironment) {
    this.broker = createBrokerCredentialCache({
      ...(environment.env !== undefined ? { env: environment.env } : {}),
      ...(environment.fetch !== undefined ? { fetch: environment.fetch } : {}),
      now: () => this.now,
    })
  }

  private get now(): number {
    return this.environment.clock.now().getTime()
  }

  private get fetchImpl(): typeof globalThis.fetch {
    return this.environment.fetch ?? globalThis.fetch
  }

  private account(alias: string): ResolvedAccount {
    return resolveAccount(this.environment.options, alias)
  }

  /** The integration that holds this alias's sign-in: its Agent Platform server's, or the derived name before then. */
  private integrationID(alias: string): string {
    return this.environment.integrationIDs?.get(alias) ?? integrationIdFor(alias)
  }

  /** A refreshed credential still belonging to this host credential: either the host is unchanged or the host stored
   * the refreshed copy itself. Comparing only refresh tokens would discard a rotated grant. */
  private matching(alias: string, hostCredential: OAuthCredential): RefreshedCredential | undefined {
    const cached = this.refreshed.get(alias)
    if (cached === undefined) return undefined
    const key = credentialKey(hostCredential)
    return cached.sourceKey === key || cached.credentialKey === key ? cached : undefined
  }

  /** The credential whose metadata is current: a cached refresh bound to this host credential supersedes the host copy. */
  private effective(alias: string, credential: OAuthCredential): OAuthCredential {
    return this.matching(alias, credential)?.credential ?? credential
  }

  private get name(): (alias: string) => string {
    const names = integrationNames(this.environment.options.accounts)
    return (alias) => names.get(alias) ?? "Colab"
  }

  async token(account: string, scopes: readonly string[], signal: AbortSignal, options?: AuthTokenOptions): Promise<string> {
    const config = this.account(account)
    if (signal.aborted) throw new ColabError("CANCELLED")
    // An Enterprise account without its project or region cannot reach Vertex; refuse before any request (design §4).
    if (config.backend === "enterprise") {
      if (!config.project || !config.region) {
        throw new ColabError("PROJECT_REQUIRED", `The enterprise account ${account} has no ${config.project ? "region" : "project"}.`, {
          next: `Set accounts.${account}.project and accounts.${account}.region in opencode.json.`,
        })
      }
    }
    // A consumer account configured read-only is never handed a token for a write scope, even if an older sign-in
    // granted one (design §4: the access setting keeps a read account from writing).
    if (config.backend === "colab" && config.access === "read" && scopes.includes(SCOPES.colaboratory)) {
      throw new ColabError("AUTH_SCOPE_MISSING", `The account ${account} is configured read-only, so it cannot request the write scope colaboratory.`, {
        next: `Set accounts.${account}.access to "write" and sign in again if this account should create or delete runtimes.`,
      })
    }
    switch (config.mode) {
      case "interactive":
        return await this.interactiveToken(config, scopes, signal)
      case "broker":
        return (await this.brokerToken(config, scopes, signal, options)).access
      case "adc":
        return await this.adcToken(config, scopes, signal)
      case "token":
        return this.environmentToken(config)
    }
  }

  private async brokerToken(
    account: ResolvedAccount,
    scopes: readonly string[],
    signal: AbortSignal,
    options?: AuthTokenOptions,
  ): Promise<BrokerCredential> {
    const credential = await this.broker(account.alias, account, signal, {
      ...(options?.forceRefresh === true ? { forceRefresh: true } : {}),
      ...(options?.sessionID !== undefined && options.sessionID !== "" ? { sessionID: options.sessionID } : {}),
      scopes,
    })
    if (credential.scopesReported && scopes.length > 0) {
      const missing = missingScopes(credential.grantedScopes, scopes)
      if (missing.length > 0) {
        throw new ColabError(
          "AUTH_SCOPE_MISSING",
          `The connector grant for ${account.alias} does not hold ${missing.join(", ")}, and Google was not called.`,
          { next: BROKER_DISCONNECTED_NEXT },
        )
      }
    }
    return credential
  }

  private async interactiveToken(account: ResolvedAccount, scopes: readonly string[], signal: AbortSignal): Promise<string> {
    const host = this.environment.host ?? hostFor(this.environment.options)
    const name = this.name(account.alias)
    if (!host) throw signInRequired(account.alias, name)
    const integrationID = this.integrationID(account.alias)
    const active = await activeCredential(host, integrationID)
    if (!active) throw signInRequired(account.alias, name)
    const hostCredential: OAuthCredential = toOAuth(active.credential)
    let credential: OAuthCredential = this.effective(account.alias, hostCredential)
    if (credential.expires <= this.now + REFRESH_SKEW_MS) {
      try {
        credential = await refreshGoogle({ alias: account.alias, name, credential, signal, options: { fetch: this.fetchImpl, now: () => this.now } })
        this.refreshed.set(account.alias, {
          sourceKey: credentialKey(hostCredential),
          credentialKey: credentialKey(credential),
          credential,
        })
      } catch (error) {
        // A transient failure keeps the last valid authority and its rotated refresh token for the next attempt.
        const revoked = ColabError.is(error) && error.code === "AUTH_REQUIRED"
        const changed = error instanceof RegisterError && error.refusal.code === "ACCOUNT_MISMATCH"
        if (revoked || changed) this.refreshed.delete(account.alias)
        if (revoked && ColabError.is(error)) {
          await reportNeedsSignIn(host, integrationID, active.connection, error.detail)
          throw signInRequired(account.alias, name, error.reason)
        }
        throw error
      }
    }
    const signIn = readSignIn(credential.metadata)
    if (!signIn) {
      throw new ColabError("AUTH_REQUIRED", `The stored Google sign-in for ${account.alias} has no scope record, so its grant cannot be checked.`, {
        next: signInNextStep(account.alias),
      })
    }
    const missing = missingScopes(signIn.grantedScopes, scopes)
    if (missing.length > 0) {
      throw new ColabError("AUTH_SCOPE_MISSING", `The sign-in for ${account.alias} does not hold ${missing.join(", ")}, and Google was not called.`, {
        next: `Run opencode mcp auth ${serverNameFor(account.alias)} in a terminal where OpenCode runs and choose ${signIn.access === "write" ? "Read and write" : "Read-only"} (the app does not list this sign-in because the server works without one).`,
      })
    }
    return credential.access
  }

  private async adcToken(account: ResolvedAccount, scopes: readonly string[], signal: AbortSignal): Promise<string> {
    const env = this.environment.env ?? process.env
    if (!this.environment.options.allowAdcInHost && isManagedHost(env)) {
      throw new ColabError("ADC_REFUSED", `The account ${account.alias} uses Application Default Credentials, which a managed host refuses unless allowAdcInHost is set.`, {
        next: `Sign in interactively for ${account.alias}, or ask the operator to set allowAdcInHost: true.`,
      })
    }
    const key = `${account.alias}|${account.impersonate ?? ""}|${[...scopes].sort().join(" ")}`
    const cached = this.adcTokens.get(key)
    if (cached && cached.expiresAt > this.now + REFRESH_SKEW_MS) return cached.token
    const minted = await adcToken({
      scopes,
      ...(account.impersonate !== undefined ? { impersonate: account.impersonate } : {}),
      environment: {
        env,
        fetch: this.fetchImpl,
        now: () => this.now,
        ...(this.environment.readFile ? { readFile: this.environment.readFile } : {}),
      },
      signal,
    })
    this.adcTokens.set(key, minted)
    return minted.token
  }

  private environmentToken(account: ResolvedAccount): string {
    if (!account.tokenEnv) {
      throw new ColabError("AUTH_REQUIRED", `The account ${account.alias} is in token mode but names no variable.`, {
        next: `Set accounts.${account.alias}.tokenEnv to the name of the variable that holds the access token.`,
      })
    }
    const value = (this.environment.env ?? process.env)[account.tokenEnv]
    if (!value || !value.trim()) {
      throw new ColabError("AUTH_REQUIRED", `The variable ${account.tokenEnv} of the account ${account.alias} is empty.`, {
        next: `Set ${account.tokenEnv} in the environment, or use interactive mode and run opencode mcp auth ${serverNameFor(account.alias)} in a terminal (the app does not list this sign-in because the server works without one).`,
      })
    }
    return value.trim()
  }

  async identity(account: string, signal: AbortSignal, options?: AuthTokenOptions): Promise<Identity | undefined> {
    const config = this.account(account)
    if (signal.aborted) throw new ColabError("CANCELLED")
    if (config.mode === "token") return undefined
    if (config.mode === "broker") {
      const probeScopes = config.backend === "enterprise" ? [SCOPES.cloudPlatform] : [SCOPES.colaboratoryReadonly]
      const credential = await this.broker(config.alias, config, signal, {
        ...(options?.forceRefresh === true ? { forceRefresh: true } : {}),
        ...(options?.sessionID !== undefined && options.sessionID !== "" ? { sessionID: options.sessionID } : {}),
        scopes: probeScopes,
      })
      if (credential.email !== undefined && credential.email.trim() !== "") {
        return { email: credential.email.trim(), verified: true }
      }
      return undefined
    }
    if (config.mode === "adc") {
      try {
        return adcIdentity({
          ...(config.impersonate !== undefined ? { impersonate: config.impersonate } : {}),
          environment: { env: this.environment.env ?? process.env, ...(this.environment.readFile ? { readFile: this.environment.readFile } : {}) },
        })
      } catch {
        return undefined
      }
    }
    const host = this.environment.host ?? hostFor(this.environment.options)
    if (!host) return undefined
    const active = await activeCredential(host, this.integrationID(account))
    if (!active) return undefined
    const credential = this.effective(account, toOAuth(active.credential))
    const signIn = readSignIn(credential.metadata)
    return signIn?.identity ? { email: signIn.identity.email, verified: signIn.identity.verified } : undefined
  }

  async scopes(account: string, options?: AuthTokenOptions): Promise<readonly string[]> {
    const config = this.account(account)
    if (config.mode === "broker") {
      return this.broker.peekScopes(account, options?.sessionID)
    }
    if (config.mode !== "interactive") return []
    const host = this.environment.host ?? hostFor(this.environment.options)
    if (!host) return []
    const active = await activeCredential(host, this.integrationID(account))
    const credential = active ? this.effective(account, toOAuth(active.credential)) : undefined
    const signIn = credential ? readSignIn(credential.metadata) : undefined
    return signIn?.grantedScopes ?? []
  }

  revoke(account: string): void {
    this.refreshed.delete(account)
    this.broker.invalidate(account)
    const prefix = `${account}|`
    for (const key of this.adcTokens.keys()) {
      if (key.startsWith(prefix)) this.adcTokens.delete(key)
    }
  }
}

/** The host's credential, narrowed to what a refresh and a scope check need. */
function toOAuth(credential: { readonly methodID?: string; readonly refresh?: string; readonly access?: string; readonly expires?: number; readonly metadata?: Readonly<Record<string, unknown>> }): OAuthCredential {
  return {
    type: "oauth",
    methodID: credential.methodID ?? "google",
    refresh: credential.refresh ?? "",
    access: credential.access ?? "",
    expires: credential.expires ?? 0,
    ...(credential.metadata !== undefined ? { metadata: credential.metadata } : {}),
  }
}
