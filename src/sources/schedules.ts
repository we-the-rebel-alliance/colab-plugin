/**
 * The `colab.schedules` snapshot: the account's Colab Enterprise schedules as a `table` (at most 100 rows), with the
 * cron, state, next run, run bounds and unverified list-price worst case per run and per month. Schedule text is Google
 * text, so rows stay cut and redacted and the answer is marked `trust: "untrusted"`.
 */
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import { providerContext } from "../handlers/context.js"
import type { ResolvedAccount } from "../options.js"
import { schedulesHandler } from "../provider/enterprise/schedules.js"
import type { Deps } from "../provider/index.js"

export const SCHEDULES = "schedules"
export const MAX_ROWS = 100
const MAX_COLUMNS = 10

export interface SchedulesSnapshot {
  readonly data: {
    readonly columns: readonly { readonly key: string; readonly label: string }[]
    readonly rows: readonly Readonly<Record<string, string | number | boolean | null>>[]
    readonly truncated?: boolean
  }
  readonly asOf: string
  readonly trust: "untrusted"
}

const COLUMNS = [
  { key: "id", label: "Schedule" },
  { key: "displayName", label: "Display name" },
  { key: "cron", label: "Cron" },
  { key: "state", label: "State" },
  { key: "nextRun", label: "Next run" },
  { key: "runsStarted", label: "Runs started" },
  { key: "maxRunCount", label: "Max runs" },
  { key: "endTime", label: "End time" },
  { key: "worstCaseUsdPerRun", label: "Worst case USD per run" },
  { key: "worstCaseUsdPerMonth", label: "Worst case USD per month" },
] as const

/** The schedule snapshot for one Enterprise account. The provider handler owns the list, template and price reads. */
export async function readSchedules(deps: Pick<Deps, "vertex" | "clock" | "options" | "prices">, account: ResolvedAccount, call: MethodCall): Promise<SchedulesSnapshot> {
  call.signal.throwIfAborted()
  const ctx = providerContext(deps as Deps, account, call)
  const answer = await schedulesHandler.run({}, ctx)
  if (answer.state !== "ok") throw new Error(answer.message)
  const rows = answer.schedules.slice(0, MAX_ROWS).map((schedule) => ({
    id: schedule.id,
    displayName: schedule.displayName,
    cron: schedule.cron,
    state: schedule.state,
    nextRun: schedule.nextRuns[0] ?? null,
    runsStarted: schedule.runsStarted ?? null,
    maxRunCount: schedule.maxRunCount ?? null,
    endTime: schedule.endTime ?? null,
    worstCaseUsdPerRun: schedule.worstCaseUsdPerRun ?? null,
    worstCaseUsdPerMonth: schedule.worstCaseUsdPerMonth ?? null,
  }))
  const truncated = answer.warnings?.includes("OUTPUT_TRUNCATED") === true || answer.schedules.length > MAX_ROWS
  return {
    data: { columns: COLUMNS.slice(0, MAX_COLUMNS).map((column) => ({ ...column })), rows, ...(truncated ? { truncated: true } : {}) },
    asOf: deps.clock.now().toISOString(),
    trust: "untrusted",
  }
}
