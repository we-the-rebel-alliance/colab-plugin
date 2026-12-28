/**
 * `accounts_list`: every configured Colab account alias, in the options' order, without mutating active credentials.
 */
import { accountName } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { TRUST } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { type MethodHandler, RegisterError, refusal } from "@we-the-rebel-alliance/plugin-contract/register"
import type { AccountListEntry } from "../accounts.js"
import { PLUGIN_NAME } from "../constants.js"
import type { ResolvedAccount } from "../options.js"

const EMPTY = { type: "object", properties: {}, additionalProperties: false }

export const ACCOUNTS_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    accounts: {
      type: "array",
      items: {
        type: "object",
        properties: {
          account: { type: "string", minLength: 1 },
          server: { type: "string", minLength: 1 },
          backend: { type: "string", enum: ["colab", "enterprise"] },
          mode: { type: "string", enum: ["interactive", "adc", "token", "broker"] },
          integrationID: { type: "string", minLength: 1 },
          credentialID: { type: "string", minLength: 1 },
          label: { type: "string", minLength: 1 },
          active: { type: "boolean" },
        },
        required: ["account", "server", "backend", "mode", "active"],
        additionalProperties: false,
      },
    },
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["accounts", "trust"],
  additionalProperties: false,
}

export interface AccountsListInput {
  readonly profiles: readonly ResolvedAccount[]
  readonly getProfiles?: (() => readonly ResolvedAccount[]) | undefined
  readonly accountDetails?: ((profile: ResolvedAccount) => Promise<AccountListEntry>) | undefined
}

function fallbackEntry(profile: ResolvedAccount): AccountListEntry {
  const active =
    profile.mode === "token"
      ? Boolean(profile.tokenEnv && process.env[profile.tokenEnv]?.trim())
      : profile.mode === "adc"
        ? Boolean(profile.project || profile.impersonate || process.env["GOOGLE_APPLICATION_CREDENTIALS"])
        : false
  return {
    account: profile.alias,
    server: accountName(PLUGIN_NAME, profile.alias),
    backend: profile.backend,
    mode: profile.mode,
    active,
  }
}

export function accountsHandler(input: AccountsListInput): MethodHandler {
  return {
    description: "List every configured Colab account alias with its server, backend, mode, non-secret connection details and whether its sign-in is active.",
    input: EMPTY,
    output: ACCOUNTS_SCHEMA,
    async run(raw) {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        throw new RegisterError(refusal("INPUT_INVALID", "accounts_list input must be an object", "Pass {} with no extra fields."))
      }
      const extra = Object.keys(raw)
      if (extra.length > 0) {
        throw new RegisterError(refusal("INPUT_INVALID", `accounts_list takes no input fields; remove ${extra.join(", ")}`, "Pass {} with no extra fields."))
      }
      const profiles = input.getProfiles?.() ?? input.profiles
      const accounts = await Promise.all(
        profiles.map((profile) => (input.accountDetails !== undefined ? input.accountDetails(profile) : Promise.resolve(fallbackEntry(profile)))),
      )
      return { accounts, trust: TRUST }
    },
  }
}
