/**
 * The contract sources: `events_list` reads `colab.runs` from the local ledger, and the `*_read` methods answer the
 * snapshot tables (`colab.runtimes`, `colab.jobs`, `colab.schedules`, `colab.specs`) and the `colab.usage` record. Every
 * answer carries `trust: "untrusted"`.
 */
import { EVENTS_LIST_INPUT_SCHEMA, PAGE_SCHEMA, parseEventsListInput } from "@we-the-rebel-alliance/plugin-contract/events"
import { refusal, RegisterError, type MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import type { Deps } from "../provider/index.js"
import { googleOwner } from "../provider/owner.js"
import { JOBS, readJobs } from "../sources/jobs.js"
import { listRuns, RUNS } from "../sources/runs.js"
import { readRuntimes, RUNTIMES } from "../sources/runtimes.js"
import { readSchedules, SCHEDULES } from "../sources/schedules.js"
import { readSpecs, SPECS } from "../sources/specs.js"
import { readUsage, USAGE } from "../sources/usage.js"
import { providerAccount } from "./context.js"
import { mapped } from "./errors.js"

const snapshotInput = (description: string) => ({
  type: "object",
  properties: { source: { type: "string", description } },
  additionalProperties: false,
})

const RUNTIMES_INPUT = snapshotInput("The snapshot to read: runtimes.")
const JOBS_INPUT = snapshotInput("The snapshot to read: jobs.")
const SCHEDULES_INPUT = snapshotInput("The snapshot to read: schedules.")
const SPECS_INPUT = snapshotInput("The snapshot to read: specs.")
const USAGE_INPUT = snapshotInput("The snapshot to read: usage.")

const TABLE_OUTPUT = {
  type: "object",
  properties: {
    data: {
      type: "object",
      properties: {
        columns: { type: "array", items: { type: "object", additionalProperties: true } },
        rows: { type: "array", items: { type: "object", additionalProperties: true } },
        truncated: { type: "boolean" },
      },
      required: ["columns", "rows"],
      additionalProperties: false,
    },
    asOf: { type: "string", minLength: 1 },
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["data", "asOf", "trust"],
  additionalProperties: false,
}

const RECORD_OUTPUT = {
  type: "object",
  properties: {
    data: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1 },
        fields: {
          type: "array",
          items: {
            type: "object",
            properties: { label: { type: "string", minLength: 1 }, value: { type: "string" } },
            required: ["label", "value"],
            additionalProperties: false,
          },
        },
      },
      required: ["title", "fields"],
      additionalProperties: false,
    },
    asOf: { type: "string", minLength: 1 },
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["data", "asOf", "trust"],
  additionalProperties: false,
}

const unknownSource = (asked: unknown, known: string): RegisterError =>
  new RegisterError(refusal("SOURCE_UNKNOWN", `Colab has no source named ${String(asked)}`, `Call it with source "${known}".`))

export function eventsListHandler(deps: Deps): MethodHandler {
  return {
    description: "List finished Colab runs and Enterprise jobs as contract events, oldest first, with a cursor bound to the account.",
    input: EVENTS_LIST_INPUT_SCHEMA,
    output: PAGE_SCHEMA,
    async run(input, call) {
      return mapped(async () => {
        const parsed = parseEventsListInput(input)
        if (!parsed.ok) throw new RegisterError(refusal("INPUT_INVALID", `events_list's input is invalid: ${parsed.problems.join("; ")}`, "Fix the input as the method's schema says, then call it again."))
        if (parsed.value.source !== undefined && parsed.value.source !== RUNS) throw unknownSource(parsed.value.source, RUNS)
        const account = providerAccount(deps, call.account)
        const owner = await googleOwner(deps, account, call.signal)
        return listRuns({ ledger: deps.ledger, clock: deps.clock, ledgerDays: deps.options.ledgerDays }, account.alias, owner, { ...parsed.value, account: account.alias })
      })
    },
  }
}

export function runtimesReadHandler(deps: Deps): MethodHandler {
  return {
    description: "Read a snapshot of the account's Colab or Enterprise runtimes as a table: spec, state, whether it is the plugin's own, taint, price and idle shutdown.",
    input: RUNTIMES_INPUT,
    output: TABLE_OUTPUT,
    async run(input, call) {
      return mapped(async () => {
        if (input.source !== undefined && input.source !== RUNTIMES) throw unknownSource(input.source, RUNTIMES)
        const account = providerAccount(deps, call.account)
        return readRuntimes(deps, account, call.signal)
      })
    },
  }
}

export function jobsReadHandler(deps: Deps): MethodHandler {
  return {
    description: "Read a snapshot of the account's Colab Enterprise jobs as a table: state, timings, compute, schedule and error.",
    input: JOBS_INPUT,
    output: TABLE_OUTPUT,
    async run(input, call) {
      return mapped(async () => {
        if (input.source !== undefined && input.source !== JOBS) throw unknownSource(input.source, JOBS)
        const account = providerAccount(deps, call.account)
        return readJobs(deps, account, call)
      })
    },
  }
}

export function schedulesReadHandler(deps: Deps): MethodHandler {
  return {
    description: "Read a snapshot of the account's Colab Enterprise schedules as a table: cron, state, next run, bounds and worst-case cost.",
    input: SCHEDULES_INPUT,
    output: TABLE_OUTPUT,
    async run(input, call) {
      return mapped(async () => {
        if (input.source !== undefined && input.source !== SCHEDULES) throw unknownSource(input.source, SCHEDULES)
        const account = providerAccount(deps, call.account)
        return readSchedules(deps, account, call)
      })
    },
  }
}

export function specsReadHandler(deps: Deps): MethodHandler {
  return {
    description: "Read a snapshot of the account's usable runtime specs or Enterprise templates as a table: eligibility, allow-list verdict and price.",
    input: SPECS_INPUT,
    output: TABLE_OUTPUT,
    async run(input, call) {
      return mapped(async () => {
        if (input.source !== undefined && input.source !== SPECS) throw unknownSource(input.source, SPECS)
        const account = providerAccount(deps, call.account)
        return readSpecs(deps, account, call)
      })
    },
  }
}

export function usageReadHandler(deps: Deps): MethodHandler {
  return {
    description: "Read a snapshot of the account's usage and cost as a record: runtime-hours today, running runtimes, Enterprise estimate and automation state.",
    input: USAGE_INPUT,
    output: RECORD_OUTPUT,
    async run(input, call) {
      return mapped(async () => {
        if (input.source !== undefined && input.source !== USAGE) throw unknownSource(input.source, USAGE)
        const account = providerAccount(deps, call.account)
        return readUsage(deps, account, call)
      })
    },
  }
}
