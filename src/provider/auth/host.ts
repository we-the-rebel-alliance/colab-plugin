/**
 * The one seam between this package and OpenCode's integration directory.
 *
 * `createProvider` (`src/provider/index.ts`) builds the `Auth` port before the plugin's `setup` has a host context, and
 * the host owns the credential store; so the port reaches the host through a bridge keyed by the exact `Options` object
 * both calls were given (`src/index.ts` passes the same object to `createProvider` and to `registerColabAccounts`,
 * whose `attachAuthHost` call binds it). A second plugin instance in one process gets its own key, and disposing one
 * registration does not detach another.
 *
 * The types are structural twins of `@opencode/plugin`'s integration connection API, so this module imports no host
 * package and is testable with a fake.
 */
import { accountName } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { PLUGIN_NAME } from "../../constants.js"
import { ColabError } from "../../domain/errors.js"
import type { ResolvedAccount } from "../../options.js"

/** OpenCode's `ConnectionInfo`, reduced to what auth reads. */
export interface HostConnection {
  readonly id?: string
  readonly type?: string
  readonly label?: string
  readonly [key: string]: unknown
}

/** OpenCode's `Credential.Value`, reduced to an OAuth credential. */
export interface HostCredential {
  readonly type: string
  readonly methodID?: string
  readonly refresh?: string
  readonly access?: string
  readonly expires?: number
  readonly metadata?: Readonly<Record<string, unknown>>
}

export interface AuthHost {
  readonly active: (integrationID: string) => Promise<HostConnection | undefined>
  readonly resolve: (connection: HostConnection) => Promise<HostCredential | undefined>
  /** Marks the connection as needing a sign-in, so the host shows it natively; best effort. */
  readonly report?: (integrationID: string, connection: HostConnection, message: string) => Promise<void>
}

const bridges = new WeakMap<object, AuthHost>()

/** Attach the host's credential store to one plugin instance's options; returns the dispose that detaches it. */
export function attachHost(options: object, host: AuthHost): () => void {
  bridges.set(options, host)
  return () => {
    if (bridges.get(options) === host) bridges.delete(options)
  }
}

export function hostFor(options: object): AuthHost | undefined {
  return bridges.get(options)
}

/** The OAuth credential of one integration id, or undefined when there is no active connection or it is not OAuth. */
export async function activeCredential(host: AuthHost, integrationID: string): Promise<{ connection: HostConnection; credential: HostCredential } | undefined> {
  let connection: HostConnection | undefined
  try {
    connection = await host.active(integrationID)
  } catch {
    return undefined
  }
  if (!connection) return undefined
  let credential: HostCredential | undefined
  try {
    credential = await host.resolve(connection)
  } catch {
    await reportNeedsSignIn(host, integrationID, connection, "OpenCode could not read the stored Google credential.")
    return undefined
  }
  if (!credential || credential.type !== "oauth" || !credential.access) return undefined
  return { connection, credential }
}

export async function reportNeedsSignIn(host: AuthHost, integrationID: string, connection: HostConnection, message: string): Promise<void> {
  if (!host.report) return
  try {
    await host.report(integrationID, connection, message)
  } catch {
    // Reporting is best effort; it must never change the call's result.
  }
}

/** The MCP server name for one alias (`colab` for `default`, `colab-<alias>` otherwise). */
export const serverNameFor = (alias: string): string => accountName(PLUGIN_NAME, alias)

/** Where a person signs in on OpenCode 2.6.7: the server connects without a sign-in, so the app hides it. */
export const signInNextStep = (alias: string): string =>
  `Run opencode mcp auth ${serverNameFor(alias)} in a terminal on the machine where OpenCode runs; OpenCode's app does not list this sign-in because the server works without one.`

/** ADC's next step: it has no sign-in in OpenCode. */
export const ADC_NEXT_STEP = "Refresh the credentials with gcloud auth application-default login, or set GOOGLE_APPLICATION_CREDENTIALS to a current service account key."

/** Message shown when the host connector-token broker has no Google Colab connector configured yet. */
export const BROKER_NOT_CONFIGURED_MESSAGE = "Your administrator has not set up Google Colab yet"

/** Next step shown when a broker-mode account is disconnected in the host connector settings. */
export const BROKER_DISCONNECTED_NEXT = "Authorise Google Colab in your workspace connector settings and try again."

/** Next step shown when the host connector-token broker rate limit is reached. */
export const BROKER_RATE_LIMITED_NEXT = "Rate limit reached; wait for the limit window to reset and retry."

/** What renews one account's access: the sign-in, the connector broker, ADC, or the variable that holds its token. */
export const accessNextStep = (account: Pick<ResolvedAccount, "alias" | "mode" | "tokenEnv">): string => {
  if (account.mode === "adc") return ADC_NEXT_STEP
  if (account.mode === "token") return `Set ${account.tokenEnv ?? `the variable that accounts.${account.alias}.tokenEnv names`} to a current access token.`
  if (account.mode === "broker") return BROKER_DISCONNECTED_NEXT
  return signInNextStep(account.alias)
}

/** A ColabError for a sign-in that is missing or expired, in the one family form. */
export function signInRequired(alias: string, _name: string, reason?: string): ColabError {
  return new ColabError("AUTH_REQUIRED", `No usable Google sign-in for ${alias}.`, {
    ...(reason !== undefined ? { reason } : {}),
    next: signInNextStep(alias),
  })
}
