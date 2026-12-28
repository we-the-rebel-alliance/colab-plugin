/**
 * The plan/commit pair: `plan_write` previews a change and `plan_delete` previews a destructive one; `write` and
 * `delete` commit exactly the plan the register minted. The register mints and expires the id, binds it to the account
 * and the committing method, and refuses a second commit; the provider's own preview/commit pair re-reads the target and
 * refuses PLAN_CHANGED when it moved.
 */
import { COMMIT_INPUT, refusal, RegisterError, type MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { type Backend, COMMIT_METHOD, PLAN_ACTIONS, PLAN_ACTION_NAMES, type PlanAction, type PlanCategory, REFUSED_PLAN_ACTIONS } from "../domain/actions.js"
import { PLAN_PARAMS } from "../domain/contract.js"
import { ColabError, ERRORS, type ErrorCode } from "../domain/errors.js"
import { NO_AUTO_RELEASE_NOTE, previewCostBound, type SpendAuthority } from "../provider/cost/metering.js"
import type { Deps } from "../provider/index.js"
import * as enterprise from "../provider/enterprise/index.js"
import * as execution from "../provider/execution/index.js"
import * as notebooks from "../provider/notebooks/index.js"
import { assertPlanOwner, currentMailtoOwnerId } from "../provider/owner.js"
import type { PlanHandler, PlanHandlers } from "../provider/types.js"
import { emitChanged } from "./changed.js"
import { assertWritable, providerAccount, providerContext } from "./context.js"
import { mapped } from "./errors.js"

/** Merge by action and backend: two packages may plan the same action on different accounts. */
function mergedPlans(): PlanHandlers {
  const merged: Record<string, Record<string, PlanHandler<PlanAction>>> = {}
  for (const source of [notebooks.PLAN_HANDLERS, execution.PLAN_HANDLERS, enterprise.PLAN_HANDLERS]) {
    for (const [action, entry] of Object.entries(source) as [PlanAction, Partial<Record<Backend, PlanHandler<PlanAction>>>][]) {
      merged[action] ??= {}
      Object.assign(merged[action]!, entry)
    }
  }
  return merged as PlanHandlers
}
const PLAN_HANDLERS: PlanHandlers = mergedPlans()

const INPUT = {
  type: "object",
  properties: {
    action: { type: "string", minLength: 1, maxLength: 64, description: "The action to preview, such as runtime.create or job.create." },
    params: { type: "object", additionalProperties: true, description: "The action's own parameters." },
  },
  required: ["action"],
  additionalProperties: false,
}

const OUTPUT = {
  type: "object",
  properties: { state: { type: "string" }, action: { type: "string" }, result: { type: "object", additionalProperties: true } },
  additionalProperties: true,
}

interface Planned {
  readonly action: PlanAction
  readonly category: PlanCategory
  readonly preview: Readonly<Record<string, unknown>>
  readonly payload: Readonly<Record<string, unknown>>
  readonly fingerprint: Readonly<Record<string, unknown>>
  readonly operation: string
  /** The spend bound the preview answered, carried to the commit answer. */
  readonly spend?: Readonly<Record<string, unknown>>
  /** Verified `mailto:` owner id recorded at preview time for owner-swap refusal on commit. */
  readonly ownerId?: string
}

const costOfResult = (result: unknown): Readonly<Record<string, unknown>> | undefined =>
  typeof result === "object" && result !== null && "cost" in result && typeof (result as { cost?: unknown }).cost === "object" && (result as { cost?: unknown }).cost !== null
    ? ((result as { cost: Readonly<Record<string, unknown>> }).cost)
    : undefined

const isPlanAction = (action: string): action is PlanAction => Object.hasOwn(PLAN_ACTIONS, action)

/** The provider handler for one action on one backend, or the refusal that says why it has none. */
function providerPlan(action: string, backend: Backend): PlanHandler<PlanAction> {
  // A refused action answers its own code and the table's own words, so a share says sharing is unsupported rather than
  // reading as a generic bad input; the alternatives follow as the next step.
  const refused = (REFUSED_PLAN_ACTIONS as Readonly<Record<string, string>>)[action] as ErrorCode | undefined
  if (refused !== undefined) throw new ColabError(refused, ERRORS[refused].meaning, { next: `${ERRORS[refused].next} The plan actions are: ${PLAN_ACTION_NAMES.join(", ")}.` })
  if (!isPlanAction(action)) throw new RegisterError(refusal("INPUT_INVALID", `There is no plan action ${action}`, `Use one of: ${PLAN_ACTION_NAMES.join(", ")}.`))
  if (!(PLAN_ACTIONS[action].backends as Partial<Record<Backend, unknown>>)[backend]) {
    const next = action === "runtime.create" && backend === "enterprise" ? 'Plan job.create with a notebook instead: Enterprise runs whole notebooks as jobs.' : `Use an account whose backend has ${action}.`
    throw new RegisterError(refusal("INPUT_INVALID", `${action} is not available on ${backend} accounts in this build`, next))
  }
  const handler = PLAN_HANDLERS[action]?.[backend] as PlanHandler<PlanAction> | undefined
  if (handler === undefined) throw new RegisterError(refusal("UNAVAILABLE", `The ${String(action)} plan on ${backend} accounts is not built`, "Use another action, or check the plugin's status."))
  return handler
}

function paramsFor(action: PlanAction, raw: unknown): unknown {
  const parsed = PLAN_PARAMS[action].safeParse(raw ?? {})
  if (parsed.success) return parsed.data
  const problems = parsed.error.issues.map((issue) => `${issue.path.join(".") || "params"}: ${issue.message}`).join("; ")
  throw new RegisterError(refusal("INPUT_INVALID", `${action}'s params are invalid: ${problems}`, "Pass the params the action's schema describes."))
}

const clampChange = (text: string, max = 500) => (text.length <= max ? text : `${text.slice(0, max - 3)}...`)

function notebookChangeLines(lead: string, notebook: unknown): string[] {
  const nb = typeof notebook === "object" && notebook !== null ? (notebook as Record<string, unknown>) : undefined
  const moreLines = typeof nb?.["moreLines"] === "number" ? (nb["moreLines"] as number) : 0
  const flaggedLines = Array.isArray(nb?.["flaggedLines"]) ? (nb["flaggedLines"] as { line: number; flags: string[]; text: string }[]) : []
  const distinctFlags = [...new Set(flaggedLines.flatMap((entry) => entry.flags))]
  const details: string[] = []
  if (moreLines > 0) details.push(`${moreLines} more line${moreLines === 1 ? "" : "s"} not shown`)
  if (distinctFlags.length > 0) details.push(`flags: ${distinctFlags.join(", ")}`)
  const first = clampChange(details.length > 0 ? `${lead} (${details.join("; ")}).` : `${lead}.`)
  const out = [first]
  const codeCells = Array.isArray(nb?.["codeCells"]) ? (nb["codeCells"] as { lines?: string[] }[]) : []
  const codeText = codeCells
    .flatMap((cell) => (Array.isArray(cell.lines) ? cell.lines : []))
    .map((line) => line.replace(/\s+/gu, " ").trim())
    .filter(Boolean)
    .join(" | ")
  if (codeText) out.push(clampChange(`Code: ${codeText}`))
  if (flaggedLines.length > 0) {
    const flaggedText = flaggedLines
      .slice(0, 6)
      .map((entry) => `L${entry.line}[${entry.flags.join("/")}] ${entry.text}`)
      .join("; ")
    const extra = flaggedLines.length > 6 ? " (and more)" : ""
    out.push(clampChange(`Flagged: ${flaggedText}${extra}`))
  }
  return out
}

/** What the preview changes, in one line per visible effect. */
function changesOf(action: PlanAction, preview: Readonly<Record<string, unknown>>): string[] {
  const at = (key: string) => (typeof preview[key] === "string" ? (preview[key] as string) : undefined)
  const cost = typeof preview["cost"] === "object" && preview["cost"] !== null ? (preview["cost"] as Record<string, unknown>) : undefined
  switch (action) {
    case "runtime.create":
      return preview["autoRelease"] === false
        ? [`Create a ${at("spec") ?? "Colab"} runtime. ${NO_AUTO_RELEASE_NOTE}`]
        : [`Create a ${at("spec") ?? "Colab"} runtime.`]
    case "runtime.delete":
      return [`Release runtime ${at("runtime") ?? "the planned runtime"}; files outside keep and memory are lost.`]
    case "runtime.stop":
      return [`Stop runtime ${at("runtime") ?? "the planned runtime"}; kernel state is lost and the disk is kept.`]
    case "job.create":
      return notebookChangeLines(`Create an Enterprise job${at("displayName") ? ` named ${at("displayName")}` : ""}`, preview["notebook"])
    case "job.delete":
      return [`Delete job ${at("job") ?? "the planned job"}.`]
    case "schedule.create": {
      const totalUsd = typeof cost?.["totalUsd"] === "number" ? (cost["totalUsd"] as number) : undefined
      const totalRuns = typeof cost?.["totalRuns"] === "number" ? (cost["totalRuns"] as number) : undefined
      const priceNote =
        totalUsd !== undefined && totalRuns !== undefined
          ? `; estimated total $${totalUsd.toFixed(2)} for ${totalRuns} runs`
          : "; total cost unknown"
      return notebookChangeLines(
        `Create schedule${at("displayName") ? ` ${at("displayName")}` : ""} with cron ${at("cron") ?? "the planned cron"}${priceNote}`,
        preview["notebook"],
      )
    }
    case "schedule.update": {
      const perMonth = typeof cost?.["perMonthUsd"] === "number" ? (cost["perMonthUsd"] as number) : undefined
      const runsPerMonth = typeof cost?.["runsPerMonth"] === "number" ? (cost["runsPerMonth"] as number) : undefined
      const note = perMonth !== undefined && runsPerMonth !== undefined ? `; estimated $${perMonth.toFixed(2)}/month (${runsPerMonth} runs/month; total unknown)` : "; total cost unknown"
      return [clampChange(`Update schedule ${at("schedule") ?? "the planned schedule"}${note}.`)]
    }
    case "schedule.resume": {
      const perMonth = typeof cost?.["perMonthUsd"] === "number" ? (cost["perMonthUsd"] as number) : undefined
      const runsPerMonth = typeof cost?.["runsPerMonth"] === "number" ? (cost["runsPerMonth"] as number) : undefined
      const note = perMonth !== undefined && runsPerMonth !== undefined ? `; estimated $${perMonth.toFixed(2)}/month (${runsPerMonth} runs/month; total unknown)` : "; total cost unknown"
      return [clampChange(`Resume schedule ${at("schedule") ?? "the planned schedule"}${note}.`)]
    }
    case "schedule.delete":
      return [`Delete schedule ${at("schedule") ?? "the planned schedule"}.`]
    case "drive.create":
      return [`Push a new Drive notebook${at("name") ? ` named ${at("name")}` : ""}.`]
    case "drive.update":
      return [`Push a new revision of ${at("drive") ?? "the planned Drive notebook"}.`]
    case "drive.trash":
      return [`Move Drive file ${at("drive") ?? "the planned file"} to the trash.`]
  }
}

function planMethod(category: PlanCategory, deps: Deps, spendAuthority?: SpendAuthority): MethodHandler {
  const authority = spendAuthority ?? "plugin-local"
  return {
    description:
      category === "write"
        ? "Preview a write-category change (a runtime, job, schedule or Drive push) and get a planId the write method commits. It writes nothing."
        : "Preview a destructive change (releasing a runtime, deleting a job, schedule or Drive file) and get a planId the delete method commits. It writes nothing.",
    input: INPUT,
    output: { type: "object", additionalProperties: true },
    async run(input, call) {
      return mapped(async () => {
        if (typeof input.action !== "string") throw new RegisterError(refusal("INPUT_INVALID", "plan needs an action", "Pass the action to preview."))
        const account = providerAccount(deps, call.account)
        assertWritable(account)
        const handler = providerPlan(input.action, account.backend)
        const action = input.action as PlanAction
        if (PLAN_ACTIONS[action].category !== category) {
          throw new RegisterError(refusal("PLAN_INVALID", `This is a ${PLAN_ACTIONS[action].category} action, not a ${category} one`, `Plan it with plan_${PLAN_ACTIONS[action].category}, then commit it with ${COMMIT_METHOD[PLAN_ACTIONS[action].category]}.`))
        }
        const params = paramsFor(action, input.params)
        const entry = (PLAN_ACTIONS[action].backends as Partial<Record<Backend, { readonly operation: string }>>)[account.backend]!
        const ownerId = await currentMailtoOwnerId(deps.auth, account.alias, call.signal)
        const previewed = await handler.preview(params as never, providerContext(deps, account, call, authority))
        const spend =
          category === "write"
            ? previewed.spend ?? (previewed.cost === undefined ? undefined : previewCostBound(previewed.cost, authority))
            : previewed.spend
        const cost = spend ?? (category === "write" ? undefined : previewed.cost)
        return {
          method: COMMIT_METHOD[category],
          output: previewed.preview,
          ...(cost === undefined ? {} : { cost }),
          changes: changesOf(action, previewed.preview),
          trust: "untrusted" as const,
          ...(previewed.warnings !== undefined && previewed.warnings.length > 0 ? { warnings: [...previewed.warnings] } : {}),
          plan: { action, category, preview: {}, payload: previewed.payload, fingerprint: previewed.fingerprint, operation: entry.operation, ...(spend === undefined ? {} : { spend }), ...(ownerId === undefined ? {} : { ownerId }) } satisfies Planned,
        }
      })
    },
  }
}

function commitMethod(category: PlanCategory, deps: Deps, spendAuthority?: SpendAuthority): MethodHandler {
  const authority = spendAuthority ?? "plugin-local"
  return {
    description: category === "write" ? "Commit a write plan by its planId. It writes only what the preview showed." : "Commit a delete plan by its planId. It deletes only what the preview showed.",
    input: COMMIT_INPUT,
    output: OUTPUT,
    async run(_input, call) {
      return mapped(async () => {
        const planned = (call.plan as { plan?: Planned } | undefined)?.plan
        if (planned === undefined || planned.category !== category) {
          throw new RegisterError(refusal("PLAN_INVALID", `This plan is not a ${category} plan`, `Plan the change with plan_${category}, then commit the planId it answers.`))
        }
        const account = providerAccount(deps, call.account)
        assertWritable(account)
        await assertPlanOwner(deps.auth, account.alias, planned.ownerId, call.signal)
        const handler = providerPlan(planned.action, account.backend)
        const result = await handler.commit({ payload: planned.payload, fingerprint: planned.fingerprint }, providerContext(deps, account, call, authority))
        // Contract §4.7: every commit nudges the area its action changed.
        await emitChanged(call, account.alias, planned.action)
        // Contract §8: an action's commit answers the action output, beside the tool's own state and result. The
        // top-level cost is the spend bound the contract parses; the detailed cost block stays in result.cost.
        const detailed = costOfResult(result)
        const cost = planned.spend ?? (detailed === undefined ? undefined : previewCostBound(detailed, authority))
        return { state: "ok", action: planned.action, result, output: result, ...(cost !== undefined ? { cost } : {}), trust: "untrusted" as const }
      })
    },
  }
}

export function planWriteHandler(deps: Deps, spendAuthority?: SpendAuthority): MethodHandler {
  return planMethod("write", deps, spendAuthority)
}

export function planDeleteHandler(deps: Deps, spendAuthority?: SpendAuthority): MethodHandler {
  return planMethod("delete", deps, spendAuthority)
}

export function writeHandler(deps: Deps, spendAuthority?: SpendAuthority): MethodHandler {
  return commitMethod("write", deps, spendAuthority)
}

export function deleteHandler(deps: Deps, spendAuthority?: SpendAuthority): MethodHandler {
  return commitMethod("delete", deps, spendAuthority)
}
