/**
 * `status`: the contract's one short answer, assembled by `statusAnswer` from the manifest, the versions, every alias's
 * state and the agents the generated access rules miss. No content, no token, no provider request.
 */
import { accountStatuses, NO_ACCOUNTS, redactReason, STATUS_SCHEMA, statusAnswer, type AccountSignal, type AccountStatus, type AccountTelemetry } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { RegisterError, type MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { DISPLAY_NAME } from "../constants.js"
import { ColabError } from "../domain/errors.js"
import type { Manifest } from "../manifest.js"
import type { Deps } from "../provider/index.js"
import type { Identity } from "../provider/ports.js"
import { accessNextStep, BROKER_NOT_CONFIGURED_MESSAGE } from "../provider/auth/host.js"
import { googleOwner, isAbortError, localOwner, mailtoOwner } from "../provider/owner.js"
import type { AuthTokenOptions } from "../provider/ports.js"
import type { ResolvedAccount } from "../options.js"

const EMPTY = { type: "object", properties: {}, additionalProperties: false }

/** One alias's state, without a Google call: the host's credential store, the connector broker, ADC metadata or an environment variable. */
export async function accountSignal(
  deps: Deps,
  account: ResolvedAccount,
  options?: AuthTokenOptions,
): Promise<AccountSignal> {
  try {
    if (account.mode === "interactive" || account.mode === "token" || account.mode === "broker") {
      return { state: "ready", owner: await googleOwner(deps, account, new AbortController().signal, options) }
    }
    let identity: Identity | undefined
    try {
      identity = await deps.auth.identity(account.alias, new AbortController().signal, options)
    } catch (error) {
      if (isAbortError(error)) throw error
      if (ColabError.is(error) && error.code === "AUTH_REQUIRED") {
        return error.reason === "broker-not-configured"
          ? { state: "needs_sign_in", reason: BROKER_NOT_CONFIGURED_MESSAGE }
          : { state: "needs_sign_in" }
      }
      if (ColabError.is(error) && error.code === "RATE_LIMITED") {
        return { state: "error", reason: redactReason(error.message.length <= 160 ? error.message : `RATE_LIMITED: ${error.next}`) }
      }
      identity = undefined
    }
    if (identity && identity.verified) {
      const verified = mailtoOwner(identity.email)
      if (verified !== undefined) return { state: "ready", owner: verified }
    }
    return { state: "needs_sign_in" }
  } catch (error) {
    if (error instanceof RegisterError && error.refusal.code === "NEEDS_SIGN_IN") return { state: "needs_sign_in" }
    if (ColabError.is(error) && error.code === "AUTH_REQUIRED") {
      return error.reason === "broker-not-configured"
        ? { state: "needs_sign_in", reason: BROKER_NOT_CONFIGURED_MESSAGE }
        : { state: "needs_sign_in" }
    }
    if (ColabError.is(error) && error.code === "RATE_LIMITED") {
      return { state: "error", reason: redactReason(error.message.length <= 160 ? error.message : `RATE_LIMITED: ${error.next}`) }
    }
    return { state: "error", reason: redactReason(error instanceof Error ? error.message : String(error)) }
  }
}

export interface StatusHandlerInput {
  readonly manifest: Manifest
  readonly version: string
  readonly hostVersion: string
  readonly profiles: readonly ResolvedAccount[]
  readonly getProfiles?: (() => readonly ResolvedAccount[]) | undefined
  readonly problems: readonly string[]
  readonly deps: Deps
  readonly accountEvents: AccountTelemetry
  readonly onAccountStates?: ((states: readonly { readonly state: "ready" | "needs_sign_in" | "error" }[]) => void | Promise<void>) | undefined
}

export function statusHandler(input: StatusHandlerInput): MethodHandler {
  return {
    description: `Read ${DISPLAY_NAME}'s state, its host range, every account alias and what to do next. It reads no content.`,
    input: EMPTY,
    output: STATUS_SCHEMA,
    async run(_input, call) {
      const problems = [...input.problems]
      const profiles = input.getProfiles?.() ?? input.profiles
      const signals: Record<string, AccountSignal> = {}
      const sessionOptions = call.sessionID ? { sessionID: call.sessionID } : undefined
      await Promise.all(
        profiles.map(async (account) => {
          signals[account.alias] = await accountSignal(input.deps, account, sessionOptions)
        }),
      )
      const accounts: readonly AccountStatus[] = profiles.length === 0 ? [...NO_ACCOUNTS] : accountStatuses(profiles.map((account) => ({ alias: account.alias })), signals)
      if (input.onAccountStates !== undefined) {
        try {
          await input.onAccountStates(accounts)
        } catch {
          // Observer failures must not fail status.
        }
      }
      input.accountEvents.record(accounts, {
        traceparent: call.traceparent,
        ...(call.tracestate === undefined ? {} : { tracestate: call.tracestate }),
      })
      const answer = statusAnswer({
        manifest: input.manifest,
        version: input.version,
        hostVersion: input.hostVersion,
        accounts,
        problems,
        unguardedAgents: await call.unguardedAgents(),
      })
      const failed = accounts.find((account) => account.state === "error")
      if (failed !== undefined && answer.state !== "error") {
        return { ...answer, state: "error", nextStep: failed.reason ?? "Check the account error and retry." }
      }
      const waiting = profiles.find((account) => signals[account.alias]?.state === "needs_sign_in")
      const waitingSignal = waiting === undefined ? undefined : signals[waiting.alias]
      return answer.state === "needs_sign_in" && waiting !== undefined
        ? { ...answer, nextStep: waitingSignal?.reason ?? accessNextStep(waiting) }
        : answer
    },
  }
}

/** Kept for the command and tests that need the local owner without a Google read. */
export { localOwner }
