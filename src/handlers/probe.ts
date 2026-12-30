/**
 * `probe`: names the signed-in owner of an account and the scopes its sign-in holds, and reads no content.
 *
 * Every declared source reports the account owner (verified email or synthetic id), matching `status`. A missing
 * credential is `NEEDS_SIGN_IN`, never an empty owner. Snapshot probes also carry the scopes the sign-in holds.
 */
import { probeResult, PROBE_SCHEMA, type ProbeResult } from "@we-the-rebel-alliance/plugin-contract/events"
import type { MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import type { Deps } from "../provider/index.js"
import { googleOwner } from "../provider/owner.js"
import { providerAccount } from "./context.js"
import { mapped } from "./errors.js"

const SOURCE_NAMES = ["runs", "runtimes", "jobs", "schedules", "specs", "usage"] as const
type SourceName = (typeof SOURCE_NAMES)[number]

const INPUT = {
  type: "object",
  properties: { source: { type: "string", enum: [...SOURCE_NAMES], description: "Which source's owner to name; runtimes by default." } },
  additionalProperties: false,
}

export function probeHandler(deps: Deps): MethodHandler {
  return {
    description: "Name the signed-in owner of an account for a declared Colab source, and the scopes held. It reads no content.",
    input: INPUT,
    output: PROBE_SCHEMA,
    async run(input, call): Promise<ProbeResult> {
      return mapped(async () => {
        const source: SourceName = typeof input.source === "string" && (SOURCE_NAMES as readonly string[]).includes(input.source) ? (input.source as SourceName) : "runtimes"
        const account = providerAccount(deps, call.account)
        const sessionOptions = call.sessionID ? { sessionID: call.sessionID } : undefined
        const owner = await googleOwner(deps, account, call.signal, sessionOptions)
        if (source === "runs") return probeResult({ source, account: account.alias, owner })
        const scopes = account.mode === "interactive" || account.mode === "broker" ? await deps.auth.scopes(account.alias, sessionOptions) : []
        return probeResult({ source, account: account.alias, owner }, scopes.length > 0 ? { scopes: [...scopes] } : {})
      })
    },
  }
}
