/**
 * The one handler table `register` wires through doors 1-3. Every declared method has exactly one entry; the register
 * refuses a missing or an undeclared one. Provider work lives in `./provider.ts`, sources in `./sources.ts`, plans in
 * `./plan.ts`, and the two contract-wide answers in `./status.ts` and `./probe.ts`.
 */
import type {
  AccountTelemetry,
  DynamicAccountAddInput,
  DynamicAccountAddOutput,
  DynamicAccountRemoveInput,
  DynamicAccountRemoveOutput,
} from "@we-the-rebel-alliance/plugin-contract/accounts"
import type { HandlerTable } from "@we-the-rebel-alliance/plugin-contract/register"
import type { AccountListEntry } from "../accounts.js"
import type { Manifest } from "../manifest.js"
import type { Deps } from "../provider/index.js"
import type { SpendAuthority } from "../provider/cost/metering.js"
import type { ResolvedAccount } from "../options.js"
import { accountsAddHandler, accountsRemoveHandler } from "./accounts-dynamic.js"
import { accountsHandler } from "./accounts.js"
import { DIRECT_TOOLS, directCommitHandler, directPlanHandler } from "./direct.js"
import { providerHandlers } from "./provider.js"
import { deleteHandler, planDeleteHandler, planWriteHandler, writeHandler } from "./plan.js"
import { probeHandler } from "./probe.js"
import { eventsListHandler, jobsReadHandler, runtimesReadHandler, schedulesReadHandler, specsReadHandler, usageReadHandler } from "./sources.js"
import { statusHandler } from "./status.js"

export interface HandlerParts {
  readonly deps: Deps
  readonly manifest: Manifest
  readonly version: string
  readonly hostVersion: string
  readonly profiles: readonly ResolvedAccount[]
  readonly getProfiles?: (() => readonly ResolvedAccount[]) | undefined
  readonly problems: readonly string[]
  readonly accountEvents: AccountTelemetry
  readonly accountDetails?: ((profile: ResolvedAccount) => Promise<AccountListEntry>) | undefined
  readonly addAccount?: ((input?: DynamicAccountAddInput) => Promise<DynamicAccountAddOutput>) | undefined
  readonly removeAccount?: ((input: DynamicAccountRemoveInput) => Promise<DynamicAccountRemoveOutput>) | undefined
  readonly onAccountStates?: ((states: readonly { readonly state: "ready" | "needs_sign_in" | "error" }[]) => void | Promise<void>) | undefined
  /** Stock OpenCode's plugin-local path allows an unknown-price bound; a hosted or signed-grant path stays strictly USD-bounded. */
  readonly spendAuthority?: SpendAuthority | undefined
}

export function createHandlers(parts: HandlerParts): HandlerTable {
  const authority = parts.spendAuthority
  const direct = Object.fromEntries(DIRECT_TOOLS.map((tool) => [`plan_${tool}`, directPlanHandler(tool, parts.deps, authority)]))
  return {
    status: statusHandler(parts),
    accounts_list: accountsHandler({ profiles: parts.profiles, getProfiles: parts.getProfiles, accountDetails: parts.accountDetails }),
    accounts_add: accountsAddHandler(parts.addAccount),
    accounts_remove: accountsRemoveHandler(parts.removeAccount),
    probe: probeHandler(parts.deps),
    ...providerHandlers(parts.deps, authority),
    events_list: eventsListHandler(parts.deps),
    runtimes_read: runtimesReadHandler(parts.deps),
    jobs_read: jobsReadHandler(parts.deps),
    schedules_read: schedulesReadHandler(parts.deps),
    specs_read: specsReadHandler(parts.deps),
    usage_read: usageReadHandler(parts.deps),
    plan_write: planWriteHandler(parts.deps, authority),
    plan_delete: planDeleteHandler(parts.deps, authority),
    write: writeHandler(parts.deps, authority),
    delete: deleteHandler(parts.deps, authority),
    ...direct,
    edit: directCommitHandler("edit", parts.deps, authority),
    run: directCommitHandler("run", parts.deps, authority),
    cancel: directCommitHandler("cancel", parts.deps, authority),
    upload: directCommitHandler("upload", parts.deps, authority),
    download: directCommitHandler("download", parts.deps, authority),
    pause: directCommitHandler("pause", parts.deps, authority),
    cleanup: directCommitHandler("cleanup", parts.deps, authority),
  }
}
