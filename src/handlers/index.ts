/**
 * The one handler table `register` wires through doors 1–3. Every declared method has exactly one entry; the register
 * refuses a missing or an undeclared one. Provider work lives in `./provider.ts`, sources in `./sources.ts`, plans in
 * `./plan.ts`, and the two contract-wide answers in `./status.ts` and `./probe.ts`.
 */
import type { AccountTelemetry } from "@we-the-rebel-alliance/plugin-contract/accounts"
import type { HandlerTable } from "@we-the-rebel-alliance/plugin-contract/register"
import type { AccountListEntry } from "../accounts.js"
import type { Manifest } from "../manifest.js"
import type { Deps } from "../provider/index.js"
import type { ResolvedAccount } from "../options.js"
import { accountsHandler } from "./accounts.js"
import { DIRECT_TOOLS, directCommitHandler, directPlanHandler } from "./direct.js"
import { providerHandlers } from "./provider.js"
import { deleteHandler, planDeleteHandler, planWriteHandler, writeHandler } from "./plan.js"
import { probeHandler } from "./probe.js"
import { eventsListHandler, runtimesReadHandler } from "./sources.js"
import { statusHandler } from "./status.js"

export interface HandlerParts {
  readonly deps: Deps
  readonly manifest: Manifest
  readonly version: string
  readonly hostVersion: string
  readonly profiles: readonly ResolvedAccount[]
  readonly problems: readonly string[]
  readonly accountEvents: AccountTelemetry
  readonly accountDetails?: ((profile: ResolvedAccount) => Promise<AccountListEntry>) | undefined
}

export function createHandlers(parts: HandlerParts): HandlerTable {
  const direct = Object.fromEntries(DIRECT_TOOLS.map((tool) => [`plan_${tool}`, directPlanHandler(tool, parts.deps)]))
  return {
    status: statusHandler(parts),
    accounts_list: accountsHandler({ profiles: parts.profiles, accountDetails: parts.accountDetails }),
    probe: probeHandler(parts.deps),
    ...providerHandlers(parts.deps),
    events_list: eventsListHandler(parts.deps),
    runtimes_read: runtimesReadHandler(parts.deps),
    plan_write: planWriteHandler(parts.deps),
    plan_delete: planDeleteHandler(parts.deps),
    write: writeHandler(parts.deps),
    delete: deleteHandler(parts.deps),
    ...direct,
    edit: directCommitHandler("edit", parts.deps),
    run: directCommitHandler("run", parts.deps),
    cancel: directCommitHandler("cancel", parts.deps),
    upload: directCommitHandler("upload", parts.deps),
    download: directCommitHandler("download", parts.deps),
    pause: directCommitHandler("pause", parts.deps),
    cleanup: directCommitHandler("cleanup", parts.deps),
  }
}
