/**
 * The `colab.jobs` snapshot: the account's Colab Enterprise execution jobs as a `table` (at most 100 rows), newest
 * first. A job's display name and error are Google text, so every row is cut and redacted and the answer is marked
 * `trust: "untrusted"`; `truncated` says when the API or the row bound cut the list.
 */
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import { providerContext } from "../handlers/context.js"
import type { ResolvedAccount } from "../options.js"
import { jobsHandler } from "../provider/enterprise/jobs.js"
import type { Deps } from "../provider/index.js"

export const JOBS = "jobs"
export const MAX_ROWS = 100
const MAX_COLUMNS = 8

export interface JobsSnapshot {
  readonly data: {
    readonly columns: readonly { readonly key: string; readonly label: string }[]
    readonly rows: readonly Readonly<Record<string, string | number | boolean | null>>[]
    readonly truncated?: boolean
  }
  readonly asOf: string
  readonly trust: "untrusted"
}

const COLUMNS = [
  { key: "id", label: "Job" },
  { key: "displayName", label: "Display name" },
  { key: "state", label: "State" },
  { key: "created", label: "Created" },
  { key: "ended", label: "Ended" },
  { key: "compute", label: "Compute" },
  { key: "schedule", label: "Schedule" },
  { key: "error", label: "Error" },
] as const

/** The job snapshot for one Enterprise account. The provider handler owns the jobs list read and its Google text bounds. */
export async function readJobs(deps: Pick<Deps, "vertex" | "clock" | "options">, account: ResolvedAccount, call: MethodCall): Promise<JobsSnapshot> {
  call.signal.throwIfAborted()
  const ctx = providerContext(deps as Deps, account, call)
  const answer = await jobsHandler.run({ limit: MAX_ROWS }, ctx)
  if (answer.state !== "ok") throw new Error(answer.message)
  const rows = answer.jobs.slice(0, MAX_ROWS).map((job) => ({
    id: job.id,
    displayName: job.displayName,
    state: job.state,
    created: job.created ?? null,
    ended: job.ended ?? null,
    compute: job.compute ?? null,
    schedule: job.schedule ?? null,
    error: job.error ?? null,
  }))
  const truncated = answer.warnings?.includes("OUTPUT_TRUNCATED") === true || answer.jobs.length > MAX_ROWS
  return {
    data: { columns: COLUMNS.slice(0, MAX_COLUMNS).map((column) => ({ ...column })), rows, ...(truncated ? { truncated: true } : {}) },
    asOf: deps.clock.now().toISOString(),
    trust: "untrusted",
  }
}
