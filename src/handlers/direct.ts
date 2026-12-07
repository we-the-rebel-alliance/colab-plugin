/**
 * The seven direct change tools, previewed and committed (contract §8): `edit`, `run`, `cancel`, `upload`, `download`,
 * `pause` and `cleanup` each get a `plan_<name>` preview that writes nothing, and the tool itself becomes the commit
 * that takes only `{ planId }`. Every one is a declared action, so a host can show the preview, bind the person's
 * consent to it and commit it under a host-signed grant.
 *
 * A preview reads what the commit will change and puts the exact input in the plan's payload, so the commit runs only
 * what the person saw. The commit re-reads the same facts and refuses `PLAN_CHANGED` when they moved, and the provider
 * handler's own checks still run: a cancel on a run that ended, an upload to a runtime that gained a client, a pause
 * of a schedule that completed.
 */
import * as z from "zod"
import { COMMIT_INPUT, refusal, RegisterError, type MethodCall, type MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { CONTRACTS, type ToolName } from "../domain/contract.js"
import type { Deps } from "../provider/index.js"
import { cleanupActions } from "../provider/cost/cleanup.js"
import { editMetadata } from "../provider/notebooks/edit-model.js"
import { notebookHash, parseNotebook } from "../provider/notebooks/model.js"
import { safeName } from "../provider/notebooks/pull.js"
import { exists, readOptionalFile, resolveWorkspacePath } from "../provider/notebooks/paths.js"
import { baseName, downloadDefault, localKind, readFolder, readLocal, resolveLocal, uploadDefault } from "../provider/execution/paths.js"
import { codeCells, previewOf, selectCells, type SourceCell } from "../provider/execution/run.js"
import { sha256Tag } from "../provider/execution/support.js"
import { screenUpload } from "../provider/execution/upload.js"
import type { HandlerContext } from "../provider/types.js"
import { assertWritable, providerAccount, providerContext } from "./context.js"
import { providerHandlers } from "./provider.js"
import { asRefusal, mapped } from "./errors.js"
import { cleanupDeps, cleanupHandler } from "./cleanup.js"

/** The tools whose change is previewed and then committed. */
export const DIRECT_TOOLS = ["edit", "run", "cancel", "upload", "download", "pause", "cleanup"] as const
export type DirectTool = (typeof DIRECT_TOOLS)[number]

export const planMethodName = (tool: DirectTool) => `plan_${tool}`

/** What a preview answers, and the input the commit will run. */
interface Draft {
  readonly preview: Readonly<Record<string, unknown>>
  readonly payload: Readonly<Record<string, unknown>>
  readonly fingerprint: Readonly<Record<string, unknown>>
  readonly changes: readonly string[]
  readonly warnings?: readonly string[]
}

/** The plan a commit carries back, as the preview answered it. */
interface StoredDirectPlan {
  readonly tool: DirectTool
  readonly input: Readonly<Record<string, unknown>>
  readonly fingerprint: Readonly<Record<string, unknown>>
}

const changed = (detail: string): never => {
  throw new RegisterError(refusal("PLAN_INVALID", detail, "Plan the change again, then commit the new planId."))
}

/** A provider refusal, as the contract's register answers it: the plugin's own error table becomes contract §12. */
function refusalOf(error: unknown): never {
  if (error instanceof RegisterError) throw error
  throw asRefusal(error)
}

const planOf = (call: MethodCall, tool: DirectTool): StoredDirectPlan => {
  const plan = (call.plan as { plan?: StoredDirectPlan } | undefined)?.plan
  if (plan === undefined || plan.tool !== tool) {
    throw new RegisterError(refusal("PLAN_INVALID", `This is not a ${planMethodName(tool)} plan`, `Plan the change with ${planMethodName(tool)}, then commit the planId it answers.`))
  }
  return plan
}

/** The plan's input, parsed again, so the commit runs the same value the preview showed. `cleanup` takes none. */
const inputOf = (tool: DirectTool, raw: Readonly<Record<string, unknown>>, account: string): unknown => {
  if (tool === "cleanup") return {}
  const parsed = CONTRACTS[tool as ToolName].input.safeParse({ ...raw, account })
  if (parsed.success) return parsed.data
  const problems = parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ")
  throw new RegisterError(refusal("INPUT_INVALID", `${tool}'s input breaks its schema: ${problems}`, "Pass only the input the method's schema describes."))
}

/** The account and provider context a preview or a commit runs with. */
function contextOf(deps: Deps, call: MethodCall): { readonly account: ReturnType<typeof providerAccount>; readonly ctx: HandlerContext } {
  const account = providerAccount(deps, call.account)
  assertWritable(account)
  return { account, ctx: providerContext(deps, account, call) }
}

const bytes = (value: unknown) => {
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/** `edit`: the notebook's hash now, and the operations the person will see applied. */
async function draftEdit(input: Record<string, unknown>, deps: Deps, ctx: HandlerContext): Promise<Draft> {
  const parsed = inputOf("edit", input, ctx.account.alias) as { path: string; ifHash?: string; ops: { op: string }[] }
  const target = await resolveWorkspacePath(parsed.path, { directory: deps.directory, allowedRoots: deps.options.allowedRoots })
  const before = await readOptionalFile(target)
  const hash = before === undefined ? undefined : notebookHash(before)
  if (parsed.ifHash !== undefined && hash !== undefined && parsed.ifHash !== hash) changed("The notebook's bytes differ from the ifHash this plan passed.")
  const cells = before === undefined ? 0 : parseNotebook(before).cells.length
  const metadata = await editMetadata(parsed as never)
  return {
    preview: {
      path: target.relative,
      creates: before === undefined,
      cellsBefore: cells,
      operations: metadata["operations"],
      kinds: metadata["ops"],
      ...(hash === undefined ? {} : { hash }),
      trust: "untrusted",
    },
    payload: { path: target.relative, ...(parsed.ifHash === undefined ? {} : { ifHash: parsed.ifHash }), ops: parsed.ops },
    fingerprint: { path: target.relative, hash: hash ?? null },
    changes: [`${before === undefined ? "Create" : "Edit"} ${target.relative}: ${parsed.ops.length} operation${parsed.ops.length === 1 ? "" : "s"} (${[...new Set(parsed.ops.map((op) => op.op))].join(", ")}).`],
  }
}

/** `run`: the runtime and the exact cells, bound by their sha256, that the commit will execute. */
async function draftRun(input: Record<string, unknown>, deps: Deps, ctx: HandlerContext): Promise<Draft> {
  const parsed = inputOf("run", input, ctx.account.alias) as { runtime: string; notebook?: { path: string }; cells?: Parameters<typeof selectCells>[1]; code?: string; timeoutSec?: number }
  if (ctx.account.backend !== "colab") {
    throw new RegisterError(
      refusal("INPUT_INVALID", "This account is a Colab Enterprise account, and the plugin runs code only on consumer runtimes it created", 'Plan colab_plan_write({ action: "job.create", params: { notebook } }) instead.'),
    )
  }
  const record = await deps.ledger.getRuntime(parsed.runtime)
  if (record === undefined || record.account !== ctx.account.alias) {
    throw new RegisterError(refusal("INPUT_INVALID", `${parsed.runtime} is not a runtime of the plugin's own on ${ctx.account.alias}`, "colab_runtimes lists the account's runtimes; plan runtime.create for a new one."))
  }
  // The selected cells, resolved exactly as the run resolves them, and bound by the sha256 of each source.
  let selected: readonly { readonly cell: SourceCell; readonly index: number }[]
  try {
    selected = parsed.code !== undefined ? codeCells(parsed.code) : selectCells((await deps.notebooks.read(parsed.notebook!.path, ctx.call.signal)).cells, parsed.cells)
  } catch (error) {
    return refusalOf(error)
  }
  const hashes = selected.map(({ cell }) => ({ id: cell.id, sha256: sha256Tag(cell.source) }))
  const what = parsed.notebook !== undefined ? `${selected.length} cell${selected.length === 1 ? "" : "s"} of ${parsed.notebook.path}` : "code"
  return {
    preview: {
      runtime: record.id,
      spec: record.spec.accelerator,
      what,
      cells: selected.slice(0, 20).map(({ cell }) => previewOf(cell)),
      allCells: hashes,
      ...(selected.length > 20 ? { moreCells: selected.length - 20 } : {}),
      timeoutSec: parsed.timeoutSec ?? null,
      binding: "the sha256 of every selected cell; the run refuses when the notebook or the code moved",
      trust: "untrusted",
    },
    payload: parsed,
    fingerprint: { runtime: record.id, state: record.state, notebook: parsed.notebook?.path ?? null, cells: hashes },
    changes: [`Run ${what} on runtime ${record.id}.`],
  }
}

/** `cancel`: the run or the Enterprise job, and the state it is in now. */
async function draftCancel(input: Record<string, unknown>, deps: Deps, ctx: HandlerContext): Promise<Draft> {
  const parsed = inputOf("cancel", input, ctx.account.alias) as { runId?: string; job?: string; restart?: boolean }
  if (parsed.job !== undefined) {
    const job = await deps.vertex.getJob(ctx.account.alias, parsed.job, ctx.call.signal)
    return {
      preview: { job: parsed.job, state: job?.state ?? "unknown", action: "cancel-requested", trust: "untrusted" },
      payload: parsed,
      fingerprint: { job: parsed.job, state: job?.state ?? "unknown" },
      changes: [`Ask Google to cancel Enterprise job ${parsed.job}.`],
    }
  }
  const run = await deps.ledger.getRun(parsed.runId!)
  if (run === undefined || run.account !== ctx.account.alias) {
    throw new RegisterError(refusal("INPUT_INVALID", `No run with id ${parsed.runId} is in the plugin's ledger`, "colab_execution lists the account's runs."))
  }
  const action = parsed.restart === true ? "restarted" : "interrupted"
  return {
    preview: { runId: run.runId, state: run.state, action, trust: "untrusted" },
    payload: parsed,
    fingerprint: { runId: run.runId, state: run.state },
    changes: [parsed.restart === true ? `Restart the kernel of run ${run.runId}; variables in memory are lost.` : `Interrupt run ${run.runId}.`],
  }
}

/** `upload`: every file that will be sent, screened exactly as the commit screens it. */
async function draftUpload(input: Record<string, unknown>, deps: Deps, ctx: HandlerContext): Promise<Draft> {
  const parsed = inputOf("upload", input, ctx.account.alias) as { runtime: string; path: string; to?: string }
  const target = await resolveLocal(parsed.path, { directory: deps.directory, allowedRoots: deps.options.allowedRoots })
  const kind = await localKind(target)
  const files: { path: string; bytes: number; sha256: string }[] = []
  let total = 0
  if (kind === "file") {
    const read = await readLocal(target, deps.options.maxUploadBytes)
    screenUpload(target.absolute, read, deps.options.allowSecretUpload)
    total = read.byteLength
    files.push({ path: baseName(parsed.path), bytes: read.byteLength, sha256: sha256Tag(read) })
  } else {
    const folder = await readFolder(target, deps.options.maxUploadBytes)
    if (folder.length === 0) throw new RegisterError(refusal("INPUT_INVALID", "The folder holds no files to upload", "Choose a file or a folder with files."))
    for (const file of folder) {
      screenUpload(file.path, file.bytes, deps.options.allowSecretUpload)
      total += file.bytes.byteLength
      files.push({ path: file.path, bytes: file.bytes.byteLength, sha256: sha256Tag(file.bytes) })
    }
  }
  const to = parsed.to ?? uploadDefault(baseName(parsed.path))
  return {
    preview: { runtime: parsed.runtime, from: target.relative, to, files: files.slice(0, 20), moreFiles: Math.max(0, files.length - 20), bytes: total, trust: "untrusted" },
    payload: parsed,
    // Every file's name and content hash: a file that changed between the preview and the commit refuses.
    fingerprint: { runtime: parsed.runtime, path: target.relative, files: files.map((file) => `${file.path}:${file.sha256}`) },
    changes: [`Upload ${files.length} file${files.length === 1 ? "" : "s"} (${total} bytes) from ${target.relative} to ${to} on runtime ${parsed.runtime}.`],
  }
}

/** `download`: the file that lands, and whether it would replace one. */
async function draftDownload(input: Record<string, unknown>, deps: Deps, ctx: HandlerContext): Promise<Draft> {
  const parsed = inputOf("download", input, ctx.account.alias) as { runtime?: string; path?: string; drive?: string; gcs?: string; to?: string; overwrite?: boolean }
  const source = parsed.drive !== undefined ? `Drive file ${parsed.drive}` : parsed.gcs !== undefined ? `GCS object ${parsed.gcs}` : `${parsed.path} on runtime ${parsed.runtime}`
  // Each source names the file the pull writes, exactly as that pull resolves it. A Drive file's own name comes from
  // `drive.files.get`, so the preview checks the target file, never the work folder a previous download made.
  let destination = parsed.to
  if (destination === undefined) {
    if (parsed.path !== undefined) destination = downloadDefault(deps.options.workDir, baseName(parsed.path))
    else if (parsed.gcs !== undefined) destination = downloadDefault(deps.options.workDir, baseName(parsed.gcs))
    else {
      const file = await deps.drive.get(ctx.account.alias, parsed.drive!, ctx.call.signal)
      if (file === undefined) {
        throw new RegisterError(refusal("INPUT_INVALID", `Drive has no notebook the plugin may see with id ${String(parsed.drive)}`, 'colab_find({ where: "drive" }) lists the notebooks the plugin may see.'))
      }
      destination = downloadDefault(deps.options.workDir, safeName(file.name))
    }
  }
  const local = await resolveLocal(destination, { directory: deps.directory, allowedRoots: deps.options.allowedRoots })
  const target = await resolveWorkspacePath(destination, { directory: deps.directory, allowedRoots: deps.options.allowedRoots })
  const present = await exists(target)
  if (present && parsed.overwrite !== true) {
    throw new RegisterError(refusal("INPUT_INVALID", `The destination ${target.relative} exists`, "Pass overwrite: true after the person agrees, or download to another path."))
  }
  return {
    preview: { source, to: local.relative, replaces: present, trust: "untrusted" },
    payload: parsed,
    fingerprint: { source, to: local.relative, present },
    changes: [`Download ${source} to ${local.relative}${present ? ", replacing the file there" : ""}.`],
  }
}

/** `pause`: the schedule and the state a pause acts on. */
async function draftPause(input: Record<string, unknown>, deps: Deps, ctx: HandlerContext): Promise<Draft> {
  const parsed = inputOf("pause", input, ctx.account.alias) as { schedule: string }
  const id = await scheduleIdOf(deps, ctx, parsed.schedule)
  const schedule = await deps.vertex.getSchedule(ctx.account.alias, id, ctx.call.signal)
  return {
    preview: { schedule: id, state: schedule?.state ?? "unknown", trust: "untrusted" },
    payload: parsed,
    fingerprint: { schedule: id, state: schedule?.state ?? "unknown" },
    changes: [`Pause Enterprise schedule ${id}; no run is lost.`],
  }
}

/** `cleanup`: every runtime the commit would release, and why each other one is left alone. */
async function draftCleanup(input: Record<string, unknown>, deps: Deps, ctx: HandlerContext): Promise<Draft> {
  inputOf("cleanup", input, ctx.account.alias)
  const now = deps.clock.now()
  const actions = (await cleanupActions(cleanupDeps(deps), now)).filter((action) => action.record.account === ctx.account.alias)
  const release = actions.filter((action) => !action.blocked).map((action) => action.record.id)
  const blocked = actions.filter((action) => action.blocked).map((action) => action.record.id)
  return {
    preview: { release, blocked, trust: "untrusted" },
    payload: {},
    fingerprint: { release, blocked },
    changes: [release.length === 0 ? "Release no runtime: nothing is idle enough to release." : `Release ${release.length} idle runtime${release.length === 1 ? "" : "s"}: ${release.join(", ")}.`],
  }
}

/** The full schedule name a schedule id names on this account. */
async function scheduleIdOf(_deps: Deps, ctx: HandlerContext, schedule: string): Promise<string> {
  if (schedule.includes("/")) return schedule
  return `projects/${ctx.account.project}/locations/${ctx.account.region}/schedules/${schedule}`
}

const DRAFTS: Record<DirectTool, (input: Record<string, unknown>, deps: Deps, ctx: HandlerContext) => Promise<Draft>> = {
  edit: draftEdit,
  run: draftRun,
  cancel: draftCancel,
  upload: draftUpload,
  download: draftDownload,
  pause: draftPause,
  cleanup: draftCleanup,
}

/** The preview fields a draft answers, in contract §8's order. */
function answerOf(draft: Draft, tool: DirectTool): Record<string, unknown> {
  return {
    method: tool,
    output: draft.preview,
    changes: [...draft.changes],
    trust: "untrusted" as const,
    ...(draft.warnings === undefined ? {} : { warnings: [...draft.warnings] }),
  }
}

/** What each change does, in the plugin's own words; `cleanup` is not one of the twenty provider tools. */
const DESCRIPTION: Readonly<Record<DirectTool, string>> = {
  edit: CONTRACTS.edit.description,
  run: CONTRACTS.run.description,
  cancel: CONTRACTS.cancel.description,
  upload: CONTRACTS.upload.description,
  download: CONTRACTS.download.description,
  pause: CONTRACTS.pause.description,
  cleanup: "Release the idle or tainted Colab runtimes of the plugin's own on an account, and report what costs money.",
}

/** A change's input schema: the tool's own, and an empty object for `cleanup`, which takes no input. */
const INPUT: Readonly<Record<DirectTool, Record<string, unknown>>> = {
  edit: inputSchema("edit"),
  run: inputSchema("run"),
  cancel: inputSchema("cancel"),
  upload: inputSchema("upload"),
  download: inputSchema("download"),
  pause: inputSchema("pause"),
  cleanup: { type: "object", properties: {}, additionalProperties: false },
}

/** One `plan_<tool>` method: it reads, writes nothing, and stores the input the commit will run. */
export function directPlanHandler(tool: DirectTool, deps: Deps): MethodHandler {
  return {
    description: `Preview ${tool}: ${DESCRIPTION[tool]} It writes nothing and answers the planId ${tool} commits.`,
    input: INPUT[tool],
    output: { type: "object", additionalProperties: true },
    async run(input, call) {
      return mapped(async () => {
        const { ctx } = contextOf(deps, call)
        const draft = await DRAFTS[tool](input as Record<string, unknown>, deps, ctx)
        const plan: StoredDirectPlan = { tool, input: draft.payload, fingerprint: draft.fingerprint }
        return { ...answerOf(draft, tool), plan }
      })
    },
  }
}

/** One `tool` commit: it takes only `{ planId }`, re-reads what the preview read, and runs the tool. */
export function directCommitHandler(tool: DirectTool, deps: Deps): MethodHandler {
  return {
    description: `Commit a ${planMethodName(tool)}: ${DESCRIPTION[tool]} It takes only the planId the preview answered.`,
    input: COMMIT_INPUT,
    output: { type: "object", additionalProperties: true },
    async run(_input, call) {
      return mapped(async () => {
        const plan = planOf(call, tool)
        const { ctx } = contextOf(deps, call)
        const now = await DRAFTS[tool](plan.input as Record<string, unknown>, deps, ctx)
        if (bytes(now.fingerprint) !== bytes(plan.fingerprint)) changed(`What ${tool} planned changed before it committed`)
        const handler = tool === "cleanup" ? cleanupHandler(deps) : providerHandlers(deps)[tool]
        if (handler === undefined) throw new RegisterError(refusal("UNAVAILABLE", `${tool} has no handler in this build`, "Check the plugin's status."))
        const result = await handler.run(plan.input as never, call)
        // Contract §8: a commit answers the action's own output, marked untrusted, beside the tool's own result.
        return { ...(typeof result === "object" && result !== null ? result : { result }), output: result, trust: "untrusted" as const }
      })
    },
  }
}

/** The tool's own input schema, with `account` left to the register and a title on every property. */
function inputSchema(tool: ToolName): Record<string, unknown> {
  const json = z.toJSONSchema(CONTRACTS[tool].input, { io: "input", unrepresentable: "any" }) as Record<string, unknown>
  const properties = { ...((json["properties"] as Record<string, unknown> | undefined) ?? {}) }
  delete properties["account"]
  const required = ((json["required"] as string[] | undefined) ?? []).filter((key) => key !== "account")
  const { $schema: _schema, ...rest } = json
  return titled({ ...rest, properties, ...(required.length === 0 ? { required: undefined } : { required }) }) as Record<string, unknown>
}

/** A key as a person reads it: `ifHash` reads "If hash", `timeoutSec` reads "Timeout sec". */
function titleOf(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .split(/\s+/)
  const first = words[0] ?? key
  return [first.charAt(0).toUpperCase() + first.slice(1), ...words.slice(1)].join(" ")
}

/** Every object property of a JSON Schema, at any depth, gets the title it does not have. */
function titled(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => titled(item))
  if (typeof value !== "object" || value === null) return value
  const record = { ...(value as Record<string, unknown>) }
  const properties = record["properties"]
  if (typeof properties === "object" && properties !== null && !Array.isArray(properties)) {
    record["properties"] = Object.fromEntries(
      Object.entries(properties as Record<string, unknown>).map(([key, item]) => {
        const child = titled(item) as Record<string, unknown>
        return [key, { ...(typeof child["title"] === "string" ? {} : { title: titleOf(key) }), ...child }]
      }),
    )
  }
  for (const key of ["oneOf", "anyOf", "allOf"]) if (record[key] !== undefined) record[key] = titled(record[key])
  if (record["items"] !== undefined) record["items"] = titled(record["items"])
  return record
}
