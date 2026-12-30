/**
 * The `colab.usage` snapshot: the account's usage and cost in the contract's `record` shape. It reuses the rich status
 * read (runtime-hours today, running runtimes, Enterprise list-price estimate today and the automation state), so every
 * number stays in one place and keeps its unverified pricing disclosure.
 */
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import { providerContext } from "../handlers/context.js"
import type { ResolvedAccount } from "../options.js"
import { runStatus } from "../provider/cost/status.js"
import type { Deps } from "../provider/index.js"

export const USAGE = "usage"

export interface UsageSnapshot {
  readonly data: {
    readonly title: string
    readonly fields: readonly { readonly label: string; readonly value: string }[]
  }
  readonly asOf: string
  readonly trust: "untrusted"
}

const cut = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`)

interface StatusCost {
  readonly consumer?: { readonly runtimeHoursToday?: number; readonly running?: number }
  readonly enterprise?: { readonly jobsToday?: { readonly usd?: number; readonly complete?: boolean; readonly unpriced?: number } }
  readonly automation?: string
}

/** The usage record for one account. The rich status read owns every provider call and cost disclosure. */
export async function readUsage(deps: Pick<Deps, "options" | "clock" | "auth" | "colab" | "runtime" | "vertex" | "ledger" | "prices">, account: ResolvedAccount, call: MethodCall): Promise<UsageSnapshot> {
  call.signal.throwIfAborted()
  const ctx = providerContext(deps as Deps, account, call)
  const status = await runStatus({}, ctx)
  if (status.state !== "ok") throw new Error(status.message)
  const cost = status.cost as unknown as StatusCost
  const jobsToday = cost.enterprise?.jobsToday
  const estimate =
    typeof jobsToday?.usd === "number"
      ? `$${jobsToday.usd} (unverified list-price estimate${jobsToday.unpriced !== undefined && jobsToday.unpriced > 0 ? `, ${jobsToday.unpriced} unpriced` : ""}${jobsToday.complete === false ? ", incomplete" : ""}; not a Google bill)`
      : "none recorded today"
  const fields = [
    { label: "Accounts", value: cut(status.accounts.map((entry) => `${entry.alias} (${entry.signedIn ? "signed in" : "signed out"})`).join(", ") || "none", 400) },
    { label: "Runtimes", value: String(status.runtimes.length) },
    { label: "Runtimes running", value: String(cost.consumer?.running ?? 0) },
    { label: "Runtime-hours today", value: `${cost.consumer?.runtimeHoursToday ?? 0} h` },
    { label: "Enterprise estimate today", value: cut(estimate, 400) },
    { label: "Automation", value: status.automation },
  ]
  return {
    data: { title: "Colab usage", fields },
    asOf: deps.clock.now().toISOString(),
    trust: "untrusted",
  }
}
