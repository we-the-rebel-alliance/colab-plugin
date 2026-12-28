/**
 * Whose a source is, as `probe` and every page name it.
 *
 * `colab.runs` and `colab.runtimes` both report the signed-in account's owner, matching `status`: the account's verified
 * email or, when Google does not vouch for one, the plugin's own scheme-qualified `colab:account:<alias>`.
 */
import { createHash } from "node:crypto"
import { hostname, userInfo } from "node:os"
import type { EventsOwner } from "@we-the-rebel-alliance/plugin-contract/events"
import { refusal, RegisterError } from "@we-the-rebel-alliance/plugin-contract/register"
import { ColabError } from "../domain/errors.js"
import type { Deps } from "./index.js"
import type { AuthTokenOptions, Identity } from "./ports.js"
import type { ResolvedAccount } from "../options.js"
import { accessNextStep } from "./auth/host.js"

const EMAIL_LABEL = /^[^\s@/?#\\]+@[^\s@/?#\\]+\.[^\s@/?#\\]+$/u
const CONTROL_CHAR = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u

/** The plugin's synthetic owner id for an account Google does not name. */
export const syntheticOwnerId = (alias: string) => `colab:account:${alias}`

const cutLabel = (text: string) => (text.length <= 200 ? text : `${text.slice(0, 199)}…`)

/** Shared owner descriptor for `token`-mode accounts across `status`, `probe` and `events_list`. */
export const tokenOwner = (alias: string): EventsOwner => ({
  id: syntheticOwnerId(alias),
  label: cutLabel(`${alias} (an access token from the environment; Google is not asked whose it is)`),
})

/** Validate and normalise a verified email address into a `mailto:` owner identity. */
export function mailtoOwner(raw: string | undefined): EventsOwner | undefined {
  if (raw === undefined || CONTROL_CHAR.test(raw) || LONE_SURROGATE.test(raw)) return undefined
  const email = raw.trim().toLowerCase()
  if (email === "" || email.length > 200 || !EMAIL_LABEL.test(email)) {
    return undefined
  }
  const at = email.indexOf("@")
  const domain = email.slice(at + 1)
  if (domain.startsWith(".") || domain.endsWith(".") || domain.includes("..")) {
    return undefined
  }
  return { id: `mailto:${email}`, label: cutLabel(email) }
}

/** Short SHA-256 digest binding an events cursor to the owner that produced it. */
export function ownerHash(ownerId: string): string {
  return createHash("sha256").update(ownerId).digest("hex").slice(0, 16)
}

/** True when a cursor owner-hash field has the expected 16 lowercase hex digit shape. */
export function isOwnerHash(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{16}$/u.test(value)
}

/**
 * Verify that a resumed cursor belongs to the current owner of `account`.
 * A mismatched digest is always refused. A verified `mailto:` owner also refuses cursors missing `o`.
 */
export function assertCursorOwner(cursorHash: string | undefined, owner: EventsOwner, account: string): void {
  const expected = ownerHash(owner.id)
  if (cursorHash !== undefined) {
    if (cursorHash !== expected) {
      throw new RegisterError(
        refusal(
          "CURSOR_INVALID",
          `The cursor belongs to a different account owner for ${account}`,
          "Call events_list again without a cursor, with since, to start over.",
        ),
      )
    }
    return
  }
  if (owner.id.startsWith("mailto:")) {
    throw new RegisterError(
      refusal(
        "CURSOR_INVALID",
        `The cursor is not bound to the current owner of ${account}`,
        "Call events_list again without a cursor, with since, to start over.",
      ),
    )
  }
}

const slug = (text: string, max: number) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, max)

export function localOwnerOf(user: string, host: string): EventsOwner {
  const computer = slug(host.replace(/\.local\.?$/i, ""), 63) || "local"
  const name = slug(user, 64) || "user"
  return { id: `os-user:${name}@${computer}`, label: `${name} on ${computer}` }
}

/** This process's OS user and computer. */
export function localOwner(): EventsOwner {
  let user: string
  try {
    user = userInfo().username
  } catch {
    user = process.env.USER ?? process.env.LOGNAME ?? ""
  }
  return localOwnerOf(user, hostname())
}

function notSignedIn(account: ResolvedAccount): RegisterError {
  return new RegisterError(
    refusal("NEEDS_SIGN_IN", `The Colab account "${account.alias}" is not signed in`, accessNextStep(account)),
  )
}

/** The Google owner of `account`, or NEEDS_SIGN_IN when it has no credential. */
export async function googleOwner(
  deps: Pick<Deps, "auth">,
  account: ResolvedAccount,
  signal: AbortSignal,
  options?: AuthTokenOptions,
): Promise<EventsOwner> {
  if (signal.aborted) throw new ColabError("CANCELLED")
  const alias = account.alias
  if (account.mode === "interactive") {
    const scopes = await deps.auth.scopes(alias, options)
    if (scopes.length === 0) throw notSignedIn(account)
  } else if (account.mode === "token") {
    try {
      await deps.auth.token(alias, [], signal, options)
    } catch (error) {
      if (ColabError.is(error) && error.code === "AUTH_REQUIRED") throw notSignedIn(account)
      throw error
    }
    return tokenOwner(alias)
  }
  let identity: Identity | undefined
  try {
    identity = await deps.auth.identity(alias, signal, options)
  } catch (error) {
    if (
      isAbortError(error) ||
      (ColabError.is(error) && (error.code === "AUTH_REQUIRED" || error.code === "RATE_LIMITED")) ||
      (account.mode === "broker" && ColabError.is(error))
    ) {
      throw error
    }
    identity = undefined
  }
  if (identity && identity.verified) {
    const verified = mailtoOwner(identity.email)
    if (verified !== undefined) return verified
  }
  const why =
    account.mode === "adc"
      ? "application default credentials that name no email"
      : account.mode === "broker"
        ? "Google named no verified email from the connector"
        : "Google named no verified email at sign-in"
  return { id: syntheticOwnerId(alias), label: cutLabel(`${alias} (${why})`) }
}

export function isAbortError(error: unknown): boolean {
  return (ColabError.is(error) && error.code === "CANCELLED") || (error instanceof Error && error.name === "AbortError")
}

/** Resolve only a verified `mailto:` owner id for binding plans; returns `undefined` when unavailable. */
export async function currentMailtoOwnerId(auth: Pick<Deps["auth"], "identity">, account: string, signal: AbortSignal): Promise<string | undefined> {
  try {
    const identity = await auth.identity(account, signal)
    if (!identity || !identity.verified) return undefined
    return mailtoOwner(identity.email)?.id
  } catch (error) {
    if (isAbortError(error)) throw error
    return undefined
  }
}

/** Fail closed with `ACCOUNT_MISMATCH` if a plan recorded a `mailto:` owner and the currently signed-in owner differs. */
export async function assertPlanOwner(
  auth: Pick<Deps["auth"], "identity">,
  account: string,
  plannedOwnerId: string | undefined,
  signal: AbortSignal,
): Promise<void> {
  if (plannedOwnerId === undefined) return
  let current: string | undefined
  try {
    const identity = await auth.identity(account, signal)
    current = identity && identity.verified ? mailtoOwner(identity.email)?.id : undefined
  } catch (error) {
    if (isAbortError(error) || (ColabError.is(error) && error.code === "AUTH_REQUIRED")) throw error
    current = undefined
  }
  if (current !== plannedOwnerId) {
    throw new RegisterError(
      refusal(
        "ACCOUNT_MISMATCH",
        `The signed-in owner of account "${account}" changed since this plan was made`,
        "Plan the action again for the currently signed-in account.",
      ),
    )
  }
}
