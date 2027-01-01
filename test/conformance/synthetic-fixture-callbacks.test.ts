/**
 * Real Colab plugin callbacks over the faithful public registration harness and the durable fixture world.
 *
 * Every declared action preview/commit pair is driven through the real handler table, dynamic accounts controller and
 * contract register with a fresh permission callback on every ask: exact payload, decline, approval, replay with no
 * duplicate attempt, restart replay, disposable filesystem boundary attempts and complete file trees for notebook and
 * download operations, host-local dynamic account add and remove with storage, profiles, listing and registrations
 * after every outcome, an uncertain provider outcome through register, and durable `colab.runs` cursor pages across
 * owner, alias, window and restart boundaries.
 */
import { createHash } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { afterEach, describe, expect, test, vi } from "vitest"
import { DYNAMIC_ACCOUNTS_STORAGE_KEY } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { OPERATIONS } from "../../src/domain/actions.js"
import { manifest } from "../../src/manifest.js"
import { DeclaredFailure, type HarnessAsk } from "../support/register-harness.js"
import { COLAB_FIXTURE_COMMIT_REPLIES, COLAB_FIXTURE_PREVIEW_REPLIES } from "../support/colab-fixture-replies.js"
import { fsBoundary, type FsBoundaryAttempt } from "../support/fs-boundary.js"
import { effectProblems, sameJson } from "../support/synthetic-effects.js"
import {
  accountAliases,
  accountEntries,
  openFixtureHarness,
  openFixtureWorld,
  seedRun,
  seedRuntime,
  type FixtureEffect,
  type FixtureHarness,
  type FixtureWorld,
} from "../support/synthetic-fixture-world.js"
import {
  COLAB_FIXTURE_CLEANUP_RUNTIME,
  COLAB_FIXTURE_DOWNLOAD_CONTENT,
  COLAB_FIXTURE_DOWNLOAD_PATH,
  COLAB_FIXTURE_EDIT_CONTENT,
  COLAB_FIXTURE_EDIT_PATH,
  COLAB_FIXTURE_EXPECTED_EFFECTS,
  COLAB_FIXTURE_INPUTS,
  COLAB_FIXTURE_JOB_DELETE,
  COLAB_FIXTURE_RUN,
  COLAB_FIXTURE_RUNTIME,
  COLAB_FIXTURE_SCHEDULE_PAUSE,
  COLAB_FIXTURE_SCHEDULE_RESUME,
  COLAB_FIXTURE_UPLOAD_CONTENT,
  COLAB_FIXTURE_UPLOAD_PATH,
} from "./synthetic-fixture.js"

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>()
  const { wrapFsPromises } = await import("../support/fs-boundary.js")
  return wrapFsPromises(actual as unknown as Record<string, unknown>)
})

const directories: string[] = []

function temporary(): string {
  const directory = mkdtempSync(join(tmpdir(), "colab-fixture-"))
  directories.push(directory)
  return directory
}

afterEach(() => {
  fsBoundary.clearFailure()
  fsBoundary.attempts.splice(0, fsBoundary.attempts.length)
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

interface TreeEntry {
  readonly type: "file" | "dir"
  readonly content?: string | undefined
}

const fileEntry = (text: string): TreeEntry => ({ type: "file", content: Buffer.from(text, "utf8").toString("base64") })
const dirEntry = (): TreeEntry => ({ type: "dir" })

function treeOf(root: string): Record<string, TreeEntry> {
  const found: Record<string, TreeEntry> = {}
  if (!existsSync(root)) return found
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
      const path = join(dir, entry.name)
      const key = relative(root, path).split("\\").join("/")
      if (entry.isDirectory()) {
        found[key] = dirEntry()
        walk(path)
      } else if (entry.isFile()) {
        found[key] = { type: "file", content: readFileSync(path).toString("base64") }
      }
    }
  }
  walk(root)
  return found
}

const treeText = (entry: TreeEntry | undefined): string => {
  if (entry === undefined || entry.type !== "file" || entry.content === undefined) throw new Error("expected a file entry")
  return Buffer.from(entry.content, "base64").toString("utf8")
}

const entries = (rows: readonly [string, TreeEntry][]): Record<string, TreeEntry> =>
  Object.fromEntries([...rows].sort(([left], [right]) => left.localeCompare(right)))

const expectTree = (actual: Record<string, TreeEntry>, expected: Record<string, TreeEntry>): void => {
  expect(Object.keys(actual).sort()).toEqual(Object.keys(expected).sort())
  for (const [path, entry] of Object.entries(expected)) expect(actual[path], path).toEqual(entry)
}

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex")
const sha256Tag = (text: string): string => `sha256:${sha256(text)}`

const setPath = (state: Record<string, unknown>, path: readonly string[], value: unknown): Record<string, unknown> => {
  const copy = structuredClone(state)
  let current: Record<string, unknown> = copy
  for (const segment of path.slice(0, -1)) {
    const next = current[segment]
    if (typeof next !== "object" || next === null || Array.isArray(next)) throw new Error(`path ${path.join(".")} is missing`)
    current = next as Record<string, unknown>
  }
  current[path.at(-1)!] = value
  return copy
}

const projectFsAttempts = (world: FixtureWorld): FsBoundaryAttempt[] =>
  fsBoundary.attempts.filter((entry) => entry.path.startsWith(world.directory) || (entry.destination ?? "").startsWith(world.directory))

const resourcesFor = (method: string, account: string | undefined): readonly string[] => {
  const row = manifest.methods[method]
  if (row === undefined) throw new Error(`unknown manifest method ${method}`)
  const alias = row.accounts === "none" ? "default" : account
  if (alias === undefined) throw new Error(`method ${method} needs an account for its resources`)
  const operations = row.operations ?? []
  return operations.length === 0 ? [`${alias}:*`] : operations.map((operation) => `${alias}:${operation}`)
}

interface ExpectedAsk {
  readonly method: string
  readonly account?: string | undefined
  readonly decision: "approve" | "decline"
}

interface DecideHarness {
  readonly decide: (request: HarnessAsk) => Promise<void>
  readonly calls: HarnessAsk[]
  readonly assertDone: () => void
}

function freshEvaluator(expected: readonly ExpectedAsk[]): DecideHarness {
  let index = 0
  const calls: HarnessAsk[] = []
  return {
    calls,
    async decide(request) {
      const row = expected[index]
      if (row === undefined) throw new Error(`unexpected permission ask ${request.action} ${JSON.stringify(request.resources)}`)
      index += 1
      calls.push(request)
      const ask = request as HarnessAsk & { readonly sessionID?: string; readonly agent?: string }
      expect(ask.sessionID).toBe("s1")
      expect(ask.agent).toBe("build")
      expect(request.action).toBe(`colab.${row.method}`)
      expect(request.resources).toEqual(resourcesFor(row.method, row.account))
      if (row.decision === "decline") throw new Error("the person declined")
    },
    assertDone() {
      expect(index, `permission asks ${JSON.stringify(calls.map((call) => ({ action: call.action, resources: call.resources })))}`).toBe(expected.length)
      expect(calls).toHaveLength(expected.length)
    },
  }
}

interface ActionCase {
  readonly id: string
  readonly preview: string
  readonly commit: string
  readonly expectedKey: string
  readonly account: string
  readonly input: Record<string, unknown>
  readonly prepare?: (world: FixtureWorld) => Promise<void>
  readonly expectedDetail: Record<string, unknown>
  readonly verifyPreview: (preview: Record<string, unknown>) => void
  readonly observe?: (world: FixtureWorld, beforeTree: Record<string, TreeEntry>) => {
    readonly effects: FixtureEffect[]
    readonly afterState: Record<string, unknown>
  }
  readonly expectedTree: (answer: Record<string, unknown>, beforeTree: Record<string, TreeEntry>) => Record<string, TreeEntry>
  readonly verifyBoundary: (answer: Record<string, unknown>, world: FixtureWorld, attempts: readonly FsBoundaryAttempt[]) => void
  readonly verify: (answer: Record<string, unknown>, world: FixtureWorld, tree: Record<string, TreeEntry>) => void
}

const cases: readonly ActionCase[] = [
  {
    id: "colab.write",
    preview: "plan_write",
    commit: "write",
    expectedKey: "write",
    account: "ent",
    input: COLAB_FIXTURE_INPUTS.plan_write!,
    expectedDetail: { scheduleName: COLAB_FIXTURE_SCHEDULE_RESUME, from: "PAUSED", to: "ACTIVE" },
    verifyPreview(preview) {
      expect(preview).toMatchObject({
        method: "write",
        trust: "untrusted",
        output: { action: "schedule.resume", schedule: { id: "fixture-schedule-resume", name: COLAB_FIXTURE_SCHEDULE_RESUME, state: "PAUSED" } },
      })
    },
    expectedTree(_answer, beforeTree) {
      return beforeTree
    },
    verifyBoundary(_answer, _world, attempts) {
      expect(attempts).toEqual([])
    },
    verify(answer) {
      expect(answer).toMatchObject({
        state: "ok",
        action: "schedule.resume",
        trust: "untrusted",
        output: { schedule: COLAB_FIXTURE_SCHEDULE_RESUME, id: "fixture-schedule-resume", state: "ACTIVE" },
      })
      expect(answer["result"]).toEqual(answer["output"])
    },
  },
  {
    id: "colab.delete",
    preview: "plan_delete",
    commit: "delete",
    expectedKey: "delete",
    account: "ent",
    input: COLAB_FIXTURE_INPUTS.plan_delete!,
    expectedDetail: { jobName: COLAB_FIXTURE_JOB_DELETE },
    verifyPreview(preview) {
      expect(preview).toMatchObject({
        method: "delete",
        trust: "untrusted",
        output: { action: "job.delete", job: { id: "fixture-job-delete", name: COLAB_FIXTURE_JOB_DELETE, displayName: "Fixture job delete", state: "JOB_STATE_SUCCEEDED" } },
      })
    },
    expectedTree(_answer, beforeTree) {
      return beforeTree
    },
    verifyBoundary(_answer, _world, attempts) {
      expect(attempts).toEqual([])
    },
    verify(answer) {
      expect(answer).toMatchObject({
        state: "ok",
        action: "job.delete",
        trust: "untrusted",
        output: { id: "fixture-job-delete", deleted: true },
      })
      expect(answer["result"]).toEqual(answer["output"])
    },
  },
  {
    id: "colab.edit",
    preview: "plan_edit",
    commit: "edit",
    expectedKey: "edit",
    account: "work",
    input: COLAB_FIXTURE_INPUTS.plan_edit!,
    expectedDetail: { path: COLAB_FIXTURE_EDIT_PATH, content: COLAB_FIXTURE_EDIT_CONTENT },
    verifyPreview(preview) {
      expect(preview).toMatchObject({ method: "edit", trust: "untrusted", output: { path: COLAB_FIXTURE_EDIT_PATH, creates: true, cellsBefore: 0, operations: 1, kinds: ["create"] } })
    },
    observe(world, beforeTree) {
      const afterTree = treeOf(world.directory)
      const changed = Object.keys(afterTree).filter((path) => afterTree[path] !== beforeTree[path] && beforeTree[path] === undefined)
      expect(changed).toEqual([COLAB_FIXTURE_EDIT_PATH])
      const content = treeText(afterTree[changed[0]!])
      return {
        effects: [{ operation: OPERATIONS.localEdit, account: "work", target: changed[0]!, detail: { path: changed[0]!, content } }],
        afterState: setPath(world.snapshot(), ["workspace", "work", "notebooks", changed[0]!], content),
      }
    },
    expectedTree(_answer, beforeTree) {
      return entries([...Object.entries(beforeTree), [COLAB_FIXTURE_EDIT_PATH, fileEntry(COLAB_FIXTURE_EDIT_CONTENT)]])
    },
    verifyBoundary(_answer, world, attempts) {
      expect(attempts.map((entry) => entry.operation)).toEqual(["writeFile", "rename"])
      expect(attempts.every((entry) => entry.outcome === "applied")).toBe(true)
      expect(attempts[0]?.path).toContain(join(world.directory, COLAB_FIXTURE_EDIT_PATH))
      expect(attempts[1]?.destination).toBe(join(world.directory, COLAB_FIXTURE_EDIT_PATH))
    },
    verify(answer, world, tree) {
      expect(answer).toMatchObject({ state: "ok", path: COLAB_FIXTURE_EDIT_PATH, output: { state: "ok", path: COLAB_FIXTURE_EDIT_PATH, cells: 0 } })
      expect(answer["hash"]).toBe(sha256Tag(COLAB_FIXTURE_EDIT_CONTENT))
      expect(treeText(tree[COLAB_FIXTURE_EDIT_PATH])).toBe(COLAB_FIXTURE_EDIT_CONTENT)
      expect(JSON.parse(readFileSync(join(world.directory, COLAB_FIXTURE_EDIT_PATH), "utf8"))).toEqual({ cells: [], metadata: {}, nbformat: 4, nbformat_minor: 5 })
    },
  },
  {
    id: "colab.run",
    preview: "plan_run",
    commit: "run",
    expectedKey: "run",
    account: "work",
    input: COLAB_FIXTURE_INPUTS.plan_run!,
    prepare: async (world) => {
      await seedRuntime(world, "work", COLAB_FIXTURE_RUNTIME)
    },
    expectedDetail: { runtime: COLAB_FIXTURE_RUNTIME, session: "oc-0123456789abcdef0123456789abcdef-scratch", code: "print('fixture')" },
    verifyPreview(preview) {
      expect(preview).toMatchObject({ method: "run", trust: "untrusted", output: { runtime: COLAB_FIXTURE_RUNTIME, spec: "NONE", what: "code", timeoutSec: 1800 } })
    },
    expectedTree(answer, beforeTree) {
      const result = answer["output"] as { readonly runId: string }
      const prefix = `.colab/runs/${result.runId}`
      return entries([
        ...Object.entries(beforeTree),
        [".colab", dirEntry()],
        [".colab/runs", dirEntry()],
        [prefix, dirEntry()],
        [`${prefix}/outputs.jsonl`, fileEntry(`${JSON.stringify({
          cellId: "code",
          outputs: [{ output_type: "stream", name: "stdout", text: "ok\n" }],
          rich: [],
          cell: {
            source: "print('fixture')",
            state: "ok",
            executionCount: null,
            ms: 0,
            stdout: "ok\n",
            stderr: "",
            fullStdout: "ok\n",
            fullStderr: "",
          },
        })}\n`)],
      ])
    },
    verifyBoundary(answer, world, attempts) {
      const result = answer["output"] as { readonly runId: string }
      const prefix = join(world.directory, ".colab", "runs", result.runId)
      expect(attempts.map((entry) => entry.operation)).toEqual(["open", "rename", "open", "rename"])
      expect(attempts.every((entry) => entry.outcome === "applied")).toBe(true)
      for (const attempt of attempts) {
        expect(attempt.path.startsWith(prefix)).toBe(true)
        if (attempt.operation === "open") expect(attempt.path).toContain("outputs.jsonl.oc-tmp-")
        if (attempt.operation === "rename") expect(attempt.destination).toBe(join(prefix, "outputs.jsonl"))
      }
    },
    verify(answer, world, tree) {
      expect(answer).toMatchObject({ state: "ok", output: { state: "ok", runtime: COLAB_FIXTURE_RUNTIME, cells: [{ state: "ok" }] } })
      const result = answer["output"] as { readonly runId: string; readonly cells: readonly { readonly ms: number }[] }
      expect(result.cells[0]?.ms).toBeGreaterThanOrEqual(0)
      const file = tree[`.colab/runs/${result.runId}/outputs.jsonl`]
      const parsed = JSON.parse(treeText(file)) as Record<string, unknown>
      expect(parsed).toMatchObject({
        cellId: "code",
        outputs: [{ output_type: "stream", name: "stdout", text: "ok\n" }],
        rich: [],
        cell: { source: "print('fixture')", state: "ok", executionCount: null, stdout: "ok\n", stderr: "", fullStdout: "ok\n", fullStderr: "" },
      })
      expect(typeof (parsed["cell"] as { readonly ms: unknown }).ms).toBe("number")
      expect(JSON.parse(readFileSync(join(world.directory, ".colab", "runs", result.runId, "outputs.jsonl"), "utf8"))).toEqual(parsed)
    },
  },
  {
    id: "colab.cancel",
    preview: "plan_cancel",
    commit: "cancel",
    expectedKey: "cancel",
    account: "work",
    input: COLAB_FIXTURE_INPUTS.plan_cancel!,
    prepare: async (world) => {
      await seedRuntime(world, "work", COLAB_FIXTURE_RUNTIME)
      await seedRun(world, { runId: COLAB_FIXTURE_RUN, account: "work", runtime: COLAB_FIXTURE_RUNTIME, state: "running" })
    },
    expectedDetail: { runtime: COLAB_FIXTURE_RUNTIME, session: `oc-0123456789abcdef0123456789abcdef-${COLAB_FIXTURE_RUN}` },
    verifyPreview(preview) {
      expect(preview).toMatchObject({ method: "cancel", trust: "untrusted", output: { runId: COLAB_FIXTURE_RUN, state: "running", action: "interrupted" } })
    },
    expectedTree(_answer, beforeTree) {
      return beforeTree
    },
    verifyBoundary(_answer, _world, attempts) {
      expect(attempts).toEqual([])
    },
    verify(answer) {
      expect(answer).toMatchObject({ state: "ok", action: "interrupted", output: { state: "ok", runId: COLAB_FIXTURE_RUN, action: "interrupted" } })
    },
  },
  {
    id: "colab.upload",
    preview: "plan_upload",
    commit: "upload",
    expectedKey: "upload",
    account: "work",
    input: COLAB_FIXTURE_INPUTS.plan_upload!,
    prepare: async (world) => {
      await seedRuntime(world, "work", COLAB_FIXTURE_RUNTIME)
      writeFileSync(join(world.directory, COLAB_FIXTURE_UPLOAD_PATH), COLAB_FIXTURE_UPLOAD_CONTENT)
    },
    expectedDetail: {
      runtime: COLAB_FIXTURE_RUNTIME,
      path: "/content/fixture-upload.txt",
      bytes: COLAB_FIXTURE_UPLOAD_CONTENT,
      sha256: sha256(COLAB_FIXTURE_UPLOAD_CONTENT),
    },
    verifyPreview(preview) {
      expect(preview).toMatchObject({
        method: "upload",
        trust: "untrusted",
        output: {
          runtime: COLAB_FIXTURE_RUNTIME,
          from: COLAB_FIXTURE_UPLOAD_PATH,
          to: "/content/fixture-upload.txt",
          files: [{ path: COLAB_FIXTURE_UPLOAD_PATH, bytes: Buffer.byteLength(COLAB_FIXTURE_UPLOAD_CONTENT), sha256: sha256Tag(COLAB_FIXTURE_UPLOAD_CONTENT) }],
          bytes: Buffer.byteLength(COLAB_FIXTURE_UPLOAD_CONTENT),
        },
      })
    },
    expectedTree(_answer, beforeTree) {
      return beforeTree
    },
    verifyBoundary(_answer, _world, attempts) {
      expect(attempts).toEqual([])
    },
    verify(answer) {
      expect(answer).toMatchObject({
        state: "ok",
        output: {
          state: "ok",
          runtime: COLAB_FIXTURE_RUNTIME,
          to: "/content/fixture-upload.txt",
          bytes: Buffer.byteLength(COLAB_FIXTURE_UPLOAD_CONTENT),
          sha256: sha256(COLAB_FIXTURE_UPLOAD_CONTENT),
        },
      })
    },
  },
  {
    id: "colab.download",
    preview: "plan_download",
    commit: "download",
    expectedKey: "download",
    account: "work",
    input: COLAB_FIXTURE_INPUTS.plan_download!,
    prepare: async (world) => {
      await seedRuntime(world, "work", COLAB_FIXTURE_RUNTIME)
    },
    expectedDetail: { path: COLAB_FIXTURE_DOWNLOAD_PATH, content: COLAB_FIXTURE_DOWNLOAD_CONTENT },
    verifyPreview(preview) {
      expect(preview).toMatchObject({
        method: "download",
        trust: "untrusted",
        output: {
          source: `/content/fixture-download.txt on runtime ${COLAB_FIXTURE_RUNTIME}`,
          to: COLAB_FIXTURE_DOWNLOAD_PATH,
          replaces: false,
          revision: sha256Tag(COLAB_FIXTURE_DOWNLOAD_CONTENT),
          sha256: sha256Tag(COLAB_FIXTURE_DOWNLOAD_CONTENT),
        },
      })
    },
    observe(world, beforeTree) {
      const afterTree = treeOf(world.directory)
      const changed = Object.keys(afterTree).filter((path) => !sameJson(afterTree[path], beforeTree[path]))
      expect(changed).toEqual([COLAB_FIXTURE_DOWNLOAD_PATH])
      const content = treeText(afterTree[changed[0]!])
      return {
        effects: [{ operation: "filesystem.write", account: "work", target: changed[0]!, detail: { path: changed[0]!, content } }],
        afterState: setPath(world.snapshot(), ["workspace", "work", "downloads", changed[0]!], content),
      }
    },
    expectedTree(_answer, beforeTree) {
      return entries([...Object.entries(beforeTree), [COLAB_FIXTURE_DOWNLOAD_PATH, fileEntry(COLAB_FIXTURE_DOWNLOAD_CONTENT)]])
    },
    verifyBoundary(_answer, world, attempts) {
      expect(attempts.map((entry) => entry.operation)).toEqual(["open", "rename"])
      expect(attempts.every((entry) => entry.outcome === "applied")).toBe(true)
      expect(attempts[0]?.path).toContain(join(world.directory, COLAB_FIXTURE_DOWNLOAD_PATH))
      expect(attempts[0]?.flags).toContain("x")
      expect(attempts[1]?.destination).toBe(join(world.directory, COLAB_FIXTURE_DOWNLOAD_PATH))
    },
    verify(answer, world, tree) {
      expect(answer).toMatchObject({
        state: "ok",
        output: {
          state: "ok",
          path: COLAB_FIXTURE_DOWNLOAD_PATH,
          bytes: Buffer.byteLength(COLAB_FIXTURE_DOWNLOAD_CONTENT),
          sha256: sha256(COLAB_FIXTURE_DOWNLOAD_CONTENT),
        },
      })
      expect(treeText(tree[COLAB_FIXTURE_DOWNLOAD_PATH])).toBe(COLAB_FIXTURE_DOWNLOAD_CONTENT)
      expect(readFileSync(join(world.directory, COLAB_FIXTURE_DOWNLOAD_PATH), "utf8")).toBe(COLAB_FIXTURE_DOWNLOAD_CONTENT)
    },
  },
  {
    id: "colab.pause",
    preview: "plan_pause",
    commit: "pause",
    expectedKey: "pause",
    account: "ent",
    input: COLAB_FIXTURE_INPUTS.plan_pause!,
    expectedDetail: { scheduleName: COLAB_FIXTURE_SCHEDULE_PAUSE, from: "ACTIVE", to: "PAUSED" },
    verifyPreview(preview) {
      expect(preview).toMatchObject({ method: "pause", trust: "untrusted", output: { schedule: COLAB_FIXTURE_SCHEDULE_PAUSE, state: "ACTIVE" } })
    },
    expectedTree(_answer, beforeTree) {
      return beforeTree
    },
    verifyBoundary(_answer, _world, attempts) {
      expect(attempts).toEqual([])
    },
    verify(answer) {
      expect(answer).toMatchObject({
        state: "ok",
        schedule: "fixture-schedule-pause",
        scheduleState: "PAUSED",
        output: { state: "ok", schedule: "fixture-schedule-pause", scheduleState: "PAUSED" },
      })
    },
  },
  {
    id: "colab.cleanup",
    preview: "plan_cleanup",
    commit: "cleanup",
    expectedKey: "cleanup",
    account: "personal",
    input: COLAB_FIXTURE_INPUTS.plan_cleanup!,
    prepare: async (world) => {
      await seedRuntime(world, "personal", COLAB_FIXTURE_CLEANUP_RUNTIME)
    },
    expectedDetail: { runtimeId: COLAB_FIXTURE_CLEANUP_RUNTIME },
    verifyPreview(preview) {
      expect(preview).toMatchObject({ method: "cleanup", trust: "untrusted", output: { release: [COLAB_FIXTURE_CLEANUP_RUNTIME], blocked: [] } })
    },
    expectedTree(_answer, beforeTree) {
      return beforeTree
    },
    verifyBoundary(_answer, _world, attempts) {
      expect(attempts).toEqual([])
    },
    verify(answer) {
      expect(answer).toMatchObject({ released: [COLAB_FIXTURE_CLEANUP_RUNTIME], blocked: [], failed: [] })
      expect(String(answer["report"])).toContain("Colab cleanup")
      expect(answer["output"]).toEqual({ report: answer["report"], released: [COLAB_FIXTURE_CLEANUP_RUNTIME], blocked: [], failed: [] })
    },
  },
]

describe("all nine Colab plan/commit pairs over the real registered handlers", () => {
  for (const entry of cases) {
    test(`${entry.id}: preview writes nothing; fresh asks decline and approve once; replay and restart change nothing`, async () => {
      const root = temporary()
      const world = openFixtureWorld({ root, access: "ask-changes" })
      if (entry.prepare !== undefined) await entry.prepare(world)
      const beforeState = world.snapshot()
      const beforeTree = treeOf(world.directory)
      const evaluator = freshEvaluator([
        { method: entry.preview, account: entry.account, decision: "approve" },
        { method: entry.commit, account: entry.account, decision: "decline" },
        { method: entry.commit, account: entry.account, decision: "approve" },
        { method: entry.commit, account: entry.account, decision: "decline" },
        { method: entry.commit, account: entry.account, decision: "approve" },
        { method: entry.commit, account: entry.account, decision: "approve" },
      ])
      let harness = await openFixtureHarness(world, { decide: evaluator.decide })
      try {
        const planned = (await harness.call(entry.preview, structuredClone(entry.input))) as Record<string, unknown>
        expect(planned["trust"]).toBe("untrusted")
        const planId = String(planned["planId"])
        expect(planId).not.toBe("")
        const { planId: replyPlanId, ...previewReply } = planned
        expect(replyPlanId).toBe(planId)
        expect(previewReply, `${entry.id} complete preview reply`).toEqual(COLAB_FIXTURE_PREVIEW_REPLIES[entry.id])
        entry.verifyPreview(planned)
        expect(world.effects).toEqual([])
        expect(world.attempts).toEqual([])
        expect(world.snapshot()).toEqual(beforeState)
        expectTree(treeOf(world.directory), beforeTree)
        expect(projectFsAttempts(world)).toEqual([])
        expect(evaluator.calls).toHaveLength(1)

        const declined = await harness.call(entry.commit, { planId }).catch((error: unknown) => error)
        expect(declined).toBeInstanceOf(DeclaredFailure)
        expect((declined as DeclaredFailure).data.code).toBe("PERMISSION_DENIED")
        expect(evaluator.calls).toHaveLength(2)
        expect(world.effects).toEqual([])
        expect(world.attempts).toEqual([])
        expect(world.snapshot()).toEqual(beforeState)
        expectTree(treeOf(world.directory), beforeTree)
        expect(projectFsAttempts(world)).toEqual([])

        const approved = (await harness.call(entry.commit, { planId })) as Record<string, unknown>
        expect(evaluator.calls).toHaveLength(3)
        const observed = entry.observe !== undefined ? entry.observe(world, beforeTree) : { effects: [...world.effects], afterState: world.snapshot() }
        const expected = COLAB_FIXTURE_EXPECTED_EFFECTS[entry.expectedKey]
        expect(effectProblems(observed.effects, beforeState, observed.afterState, expected), entry.id).toEqual([])
        for (const item of observed.effects) expect(item.account).toBe(entry.account)
        expect(observed.effects[0]?.detail, `${entry.id} payload`).toEqual(entry.expectedDetail)
        expect(observed.afterState).not.toEqual(beforeState)
        const commitReply = structuredClone(approved)
        if (entry.id === "colab.run") {
          const runId = String(commitReply["runId"])
          expect(runId).toMatch(/^[0-9a-z]+$/)
          const output = commitReply["output"] as Record<string, unknown>
          expect(output["runId"]).toBe(runId)
          const runFile = `.colab/runs/${runId}/outputs.jsonl`
          expect(commitReply["files"]).toEqual([runFile])
          expect(output["files"]).toEqual([runFile])
          const topCell = (commitReply["cells"] as Record<string, unknown>[])[0]
          const outputCell = (output["cells"] as Record<string, unknown>[])[0]
          if (topCell === undefined || outputCell === undefined) throw new Error("the run reply has no cell")
          expect(topCell["ms"]).toBeTypeOf("number")
          expect(outputCell["ms"]).toBeTypeOf("number")
          commitReply["runId"] = "<runId>"
          output["runId"] = "<runId>"
          commitReply["files"] = [".colab/runs/<runId>/outputs.jsonl"]
          output["files"] = [".colab/runs/<runId>/outputs.jsonl"]
          topCell["ms"] = 0
          outputCell["ms"] = 0
        }
        expect(commitReply, `${entry.id} complete commit reply`).toEqual(COLAB_FIXTURE_COMMIT_REPLIES[entry.id])
        const treeAfterApproved = treeOf(world.directory)
        entry.verify(approved, world, treeAfterApproved)
        const expectedAfter = entry.expectedTree(approved, beforeTree)
        if (entry.id === "colab.run") {
          const runResult = approved["output"] as { readonly runId: string }
          const outputPath = `.colab/runs/${runResult.runId}/outputs.jsonl`
          const parsed = JSON.parse(treeText(treeAfterApproved[outputPath])) as Record<string, unknown>
          const cell = { ...(parsed["cell"] as Record<string, unknown>), ms: 0 }
          expectTree({ ...treeAfterApproved, [outputPath]: fileEntry(`${JSON.stringify({ ...parsed, cell })}\n`) }, expectedAfter)
        } else {
          expectTree(treeAfterApproved, expectedAfter)
        }
        const boundaryAfterApproved = projectFsAttempts(world)
        entry.verifyBoundary(approved, world, boundaryAfterApproved)
        if (!entry.observe) {
          expect(world.effects).toHaveLength(1)
          expect(world.attempts).toHaveLength(1)
          expect(world.attempts[0]).toEqual(world.effects[0])
        } else {
          expect(world.effects).toEqual([])
          expect(world.attempts).toEqual([])
        }
        const stateAfterApproved = world.snapshot()
        const fsCountAfterApproved = projectFsAttempts(world).length

        const refusedReplay = await harness.call(entry.commit, { planId }).catch((error: unknown) => error)
        expect(refusedReplay).toBeInstanceOf(DeclaredFailure)
        expect((refusedReplay as DeclaredFailure).data.code).toBe("PERMISSION_DENIED")
        expect(evaluator.calls).toHaveLength(4)
        expect(world.snapshot()).toEqual(stateAfterApproved)
        expectTree(treeOf(world.directory), treeAfterApproved)
        expect(projectFsAttempts(world)).toHaveLength(fsCountAfterApproved)
        expect(world.effects).toHaveLength(entry.observe ? 0 : 1)
        expect(world.attempts).toHaveLength(entry.observe ? 0 : 1)

        const replayed = (await harness.call(entry.commit, { planId })) as Record<string, unknown>
        expect(evaluator.calls).toHaveLength(5)
        expect(replayed, `${entry.id} replay response`).toEqual(approved)
        expect(world.snapshot()).toEqual(stateAfterApproved)
        expectTree(treeOf(world.directory), treeAfterApproved)
        expect(projectFsAttempts(world)).toHaveLength(fsCountAfterApproved)
        expect(world.effects).toHaveLength(entry.observe ? 0 : 1)
        expect(world.attempts).toHaveLength(entry.observe ? 0 : 1)

        await harness.dispose()
        const reopened = openFixtureWorld({ root, access: "ask-changes" })
        harness = await openFixtureHarness(reopened, { decide: evaluator.decide })
        const restarted = (await harness.call(entry.commit, { planId })) as Record<string, unknown>
        expect(evaluator.calls).toHaveLength(6)
        expect(restarted, `${entry.id} restart replay`).toEqual(approved)
        expect(reopened.snapshot()).toEqual(stateAfterApproved)
        expectTree(treeOf(reopened.directory), treeAfterApproved)
        expect(projectFsAttempts(reopened)).toHaveLength(fsCountAfterApproved)
        expect(reopened.effects).toEqual([])
        expect(reopened.attempts).toEqual([])
        evaluator.assertDone()
      } finally {
        await harness.dispose().catch(() => undefined)
      }
    })
  }

  test("malformed input, unknown plan and wrong plan category refuse with fresh evaluated approvals and no effects", async () => {
    const root = temporary()
    const world = openFixtureWorld({ root, access: "ask-changes" })
    const evaluator = freshEvaluator([
      { method: "plan_write", account: "ent", decision: "approve" },
      { method: "plan_edit", account: "work", decision: "approve" },
      { method: "edit", account: "work", decision: "approve" },
    ])
    const harness = await openFixtureHarness(world, { decide: evaluator.decide })
    try {
      const beforeState = world.snapshot()
      const beforeTree = treeOf(world.directory)
      const extra = await harness.call("plan_edit", { ...structuredClone(COLAB_FIXTURE_INPUTS.plan_edit!), __extra: true }).catch((error: unknown) => error)
      expect(extra).toBeInstanceOf(DeclaredFailure)
      expect((extra as DeclaredFailure).data.code).toBe("INPUT_INVALID")
      const wrongAction = await harness.call("plan_write", { account: "ent", action: "job.delete", params: { job: COLAB_FIXTURE_JOB_DELETE } }).catch((error: unknown) => error)
      expect(wrongAction).toBeInstanceOf(DeclaredFailure)
      expect((wrongAction as DeclaredFailure).data.code).toBe("PLAN_INVALID")
      expect(evaluator.calls).toHaveLength(1)
      const unknownPlan = await harness.call("edit", { planId: "plan_unknown_fixture" }).catch((error: unknown) => error)
      expect(unknownPlan).toBeInstanceOf(DeclaredFailure)
      expect((unknownPlan as DeclaredFailure).data.code).toBe("PLAN_INVALID")
      expect(evaluator.calls).toHaveLength(1)
      const editPlan = (await harness.call("plan_edit", structuredClone(COLAB_FIXTURE_INPUTS.plan_edit!))) as { planId: string }
      expect(evaluator.calls).toHaveLength(2)
      const wrongAccount = await harness.call("edit", { planId: editPlan.planId, account: "personal" }).catch((error: unknown) => error)
      expect(wrongAccount).toBeInstanceOf(DeclaredFailure)
      expect(["PLAN_INVALID", "INPUT_INVALID"]).toContain((wrongAccount as DeclaredFailure).data.code)
      expect(evaluator.calls).toHaveLength(2)
      const wrongCommit = await harness.call("edit", { planId: editPlan.planId, account: "ent" }).catch((error: unknown) => error)
      expect(wrongCommit).toBeInstanceOf(DeclaredFailure)
      expect(["PLAN_INVALID", "INPUT_INVALID"]).toContain((wrongCommit as DeclaredFailure).data.code)
      expect(evaluator.calls).toHaveLength(2)
      const approved = (await harness.call("edit", { planId: editPlan.planId })) as Record<string, unknown>
      expect(approved.state).toBe("ok")
      expect(evaluator.calls).toHaveLength(3)
      expect(world.effects).toEqual([])
      expect(world.attempts).toEqual([])
      expect(world.snapshot()).toEqual(beforeState)
      expectTree(treeOf(world.directory), entries([...Object.entries(beforeTree), [COLAB_FIXTURE_EDIT_PATH, fileEntry(COLAB_FIXTURE_EDIT_CONTENT)]]))
      expect(projectFsAttempts(world).map((entry) => entry.operation)).toEqual(["writeFile", "rename"])
      evaluator.assertDone()
    } finally {
      await harness.dispose()
    }
  })

  test("notebook and download failed and duplicate boundary attempts leave no file or temporary residue", async () => {
    for (const kind of ["edit", "download"] as const) {
      const root = temporary()
      const world = openFixtureWorld({ root, access: "ask-changes" })
      const input = kind === "edit" ? COLAB_FIXTURE_INPUTS.plan_edit! : COLAB_FIXTURE_INPUTS.plan_download!
      const target = kind === "edit" ? COLAB_FIXTURE_EDIT_PATH : COLAB_FIXTURE_DOWNLOAD_PATH
      if (kind === "download") await seedRuntime(world, "work", COLAB_FIXTURE_RUNTIME)
      const beforeState = world.snapshot()
      const beforeTree = treeOf(world.directory)
      const previewMethod = kind === "edit" ? "plan_edit" : "plan_download"
      const evaluator = freshEvaluator([
        { method: previewMethod, account: "work", decision: "approve" },
        { method: kind, account: "work", decision: "approve" },
        { method: previewMethod, account: "work", decision: "approve" },
        { method: kind, account: "work", decision: "approve" },
        { method: kind, account: "work", decision: "approve" },
      ])
      const harness = await openFixtureHarness(world, { decide: evaluator.decide })
      try {
        const planned = (await harness.call(previewMethod, structuredClone(input))) as { planId: string }
        expect(projectFsAttempts(world)).toEqual([])
        fsBoundary.armFailure(kind === "edit" ? "writeFile" : "open", (path) => path.includes(join(world.directory, target)), "EIO")
        const failed = await harness.call(kind, { planId: planned.planId }).catch((error: unknown) => error)
        expect(failed).toBeInstanceOf(DeclaredFailure)
        expect((failed as DeclaredFailure).data.code).toBe("UNAVAILABLE")
        const failedAttempts = projectFsAttempts(world)
        expect(failedAttempts.map((entry) => entry.operation)).toEqual(kind === "edit" ? ["writeFile", "unlink"] : ["open"])
        expect(failedAttempts[0]?.outcome).toBe("failed")
        expect(failedAttempts[0]?.code).toBe("EIO")
        expect(failedAttempts[0]?.path).toContain(join(world.directory, target))
        if (kind === "edit") {
          expect(failedAttempts[1]?.outcome).toBe("failed")
          expect(failedAttempts[1]?.code).toBe("ENOENT")
        }
        expect(failedAttempts.some((entry) => entry.operation === "rename")).toBe(false)
        expectTree(treeOf(world.directory), beforeTree)
        expect(world.snapshot()).toEqual(beforeState)
        expect(world.effects).toEqual([])
        expect(world.attempts).toEqual([])
        // A fresh plan after the failed attempt writes once, and replay adds no duplicate boundary attempt.
        const replanned = (await harness.call(previewMethod, structuredClone(input))) as { planId: string }
        const approved = (await harness.call(kind, { planId: replanned.planId })) as Record<string, unknown>
        expect(approved.state).toBe("ok")
        const attempts = projectFsAttempts(world)
        expect(attempts.map((entry) => entry.operation)).toEqual(
          kind === "edit" ? ["writeFile", "unlink", "writeFile", "rename"] : ["open", "open", "rename"],
        )
        expect(attempts.map((entry) => entry.outcome)).toEqual(kind === "edit" ? ["failed", "failed", "applied", "applied"] : ["failed", "applied", "applied"])
        expectTree(treeOf(world.directory), entries([...Object.entries(beforeTree), [target, fileEntry(kind === "edit" ? COLAB_FIXTURE_EDIT_CONTENT : COLAB_FIXTURE_DOWNLOAD_CONTENT)]]))
        const attemptsAfterApproval = attempts.length
        const approvedAgain = (await harness.call(kind, { planId: replanned.planId })) as Record<string, unknown>
        expect(approvedAgain).toEqual(approved)
        expect(projectFsAttempts(world)).toHaveLength(attemptsAfterApproval)
        evaluator.assertDone()
      } finally {
        fsBoundary.clearFailure()
        await harness.dispose()
      }
    }
  })

  test("an uncertain provider outcome through register keeps its one effect and state, and replay or restart never reattempts", async () => {
    const root = temporary()
    const world = openFixtureWorld({ root, access: "ask-changes" })
    const evaluator = freshEvaluator([
      { method: "plan_pause", account: "ent", decision: "approve" },
      { method: "pause", account: "ent", decision: "approve" },
    ])
    let harness = await openFixtureHarness(world, { decide: evaluator.decide })
    try {
      const before = world.snapshot()
      const planned = (await harness.call("plan_pause", structuredClone(COLAB_FIXTURE_INPUTS.plan_pause!))) as { planId: string }
      expect(world.effects).toEqual([])
      expect(world.attempts).toEqual([])
      world.armUncertain(OPERATIONS.schedulesPause, { account: "ent", target: COLAB_FIXTURE_SCHEDULE_PAUSE })
      const uncertain = await harness.call("pause", { planId: planned.planId }).catch((error: unknown) => error)
      expect(uncertain).toBeInstanceOf(DeclaredFailure)
      expect((uncertain as DeclaredFailure).data.code).toBe("UNAVAILABLE")
      expect(evaluator.calls).toHaveLength(2)
      expect(world.effects).toHaveLength(1)
      expect(world.attempts).toHaveLength(1)
      expect(world.attempts[0]).toEqual(world.effects[0])
      expect(effectProblems(world.effects, before, world.snapshot(), COLAB_FIXTURE_EXPECTED_EFFECTS.pause)).toEqual([])
      const afterUncertain = world.snapshot()
      const effectsAfterUncertain = world.effects.length
      const attemptsAfterUncertain = world.attempts.length

      const replay = await harness.call("pause", { planId: planned.planId }).catch((error: unknown) => error)
      expect(replay).toBeInstanceOf(DeclaredFailure)
      expect((replay as DeclaredFailure).data.code).toBe("PLAN_USED")
      expect(world.snapshot()).toEqual(afterUncertain)
      expect(world.effects).toHaveLength(effectsAfterUncertain)
      expect(world.attempts).toHaveLength(attemptsAfterUncertain)

      await harness.dispose()
      const reopened = openFixtureWorld({ root, access: "ask-changes" })
      harness = await openFixtureHarness(reopened, { decide: evaluator.decide })
      const restarted = await harness.call("pause", { planId: planned.planId }).catch((error: unknown) => error)
      expect(restarted).toBeInstanceOf(DeclaredFailure)
      expect((restarted as DeclaredFailure).data.code).toBe("PLAN_USED")
      expect(reopened.snapshot()).toEqual(afterUncertain)
      expect(reopened.effects).toEqual([])
      expect(reopened.attempts).toEqual([])
      evaluator.assertDone()
    } finally {
      await harness.dispose().catch(() => undefined)
    }
  })
})


describe("world attempts at actual provider entry", () => {
  test("refused missing-target provider calls record an attempt with no effect or state change", async () => {
    const root = temporary()
    const world = openFixtureWorld({ root, access: "all" })
    const before = world.snapshot()
    await expect(world.deps.colab.deleteRuntime("work", "oc-missing-runtime", new AbortController().signal)).rejects.toMatchObject({ code: "NOT_FOUND" })
    await expect(world.deps.vertex.deleteJob("ent", `${COLAB_FIXTURE_JOB_DELETE}-missing`, new AbortController().signal)).rejects.toMatchObject({ code: "NOT_FOUND" })
    await expect(world.deps.vertex.pauseSchedule("ent", `${COLAB_FIXTURE_SCHEDULE_PAUSE}-missing`, new AbortController().signal)).rejects.toMatchObject({ code: "NOT_FOUND" })
    await expect(world.deps.colab.deleteRuntime("unknown-alias", "oc-missing-runtime", new AbortController().signal)).rejects.toMatchObject({ code: "ACCOUNT_UNKNOWN" })
    await expect(world.deps.colab.createRuntime("unknown-alias", { runtimeId: "oc-new", spec: { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" }, requestId: "req", waitMs: 1 }, new AbortController().signal)).rejects.toMatchObject({ code: "ACCOUNT_UNKNOWN" })
    expect(world.attempts).toHaveLength(5)
    expect(world.attempts.map((entry) => [entry.operation, entry.account, entry.target])).toEqual([
      ["colaboratory.runtimes.delete", "work", "oc-missing-runtime"],
      ["aiplatform.projects.locations.notebookExecutionJobs.delete", "ent", `${COLAB_FIXTURE_JOB_DELETE}-missing`],
      ["aiplatform.projects.locations.schedules.pause", "ent", `${COLAB_FIXTURE_SCHEDULE_PAUSE}-missing`],
      ["colaboratory.runtimes.delete", "unknown-alias", "oc-missing-runtime"],
      ["colaboratory.runtimes.create", "unknown-alias", "oc-new"],
    ])
    expect(world.effects).toEqual([])
    expect(world.snapshot()).toEqual(before)
  })
})

describe("host-local dynamic accounts with storage, profiles, listing and registrations", () => {
  test("every refusal and approval keeps storage, profiles, alias listing and registrations exact across reopen", async () => {
    const root = temporary()
    const storage = new Map<string, unknown>()
    const evaluator = freshEvaluator([
      { method: "accounts_list", decision: "approve" },
      { method: "accounts_add", decision: "decline" },
      { method: "accounts_list", decision: "approve" },
      { method: "accounts_add", decision: "approve" },
      { method: "accounts_list", decision: "approve" },
      { method: "accounts_list", decision: "approve" },
      { method: "accounts_remove", decision: "decline" },
      { method: "accounts_list", decision: "approve" },
      { method: "accounts_remove", decision: "approve" },
      { method: "accounts_list", decision: "approve" },
      { method: "accounts_list", decision: "approve" },
    ])
    const worlds: FixtureWorld[] = []
    const open = async (): Promise<FixtureHarness> => {
      const world = openFixtureWorld({ root, access: "all" })
      worlds.push(world)
      return openFixtureHarness(world, { storage, syncAccounts: true, decide: evaluator.decide })
    }
    const profilesByAlias: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
      work: { access: "write" },
      personal: { access: "write" },
      ent: {
        backend: "enterprise",
        access: "write",
        project: "fixture-proj",
        region: "us-central1",
        outputBucket: "gs://fixture-bucket",
        serviceAccount: "fixture-runner@fixture-proj.iam.gserviceaccount.com",
      },
      fixturetemp: { access: "write" },
    }
    const verifyReopen = async (
      expectedAliases: readonly string[],
      expectedEntries: readonly Record<string, unknown>[],
      expectedStorage: readonly string[],
    ): Promise<FixtureHarness> => {
      const reopened = await open()
      const listed = await reopened.call("accounts_list", {})
      expect(accountAliases(listed)).toEqual(expectedAliases)
      expect(accountEntries(listed)).toEqual(expectedEntries)
      expect(reopened.accounts.profiles()).toEqual(expectedAliases.map((alias) => ({ alias, profile: profilesByAlias[alias] })))
      expect(
        reopened.accounts.resolvedProfiles().map(({ alias, backend, access, project, region, outputBucket, serviceAccount }) => ({
          alias,
          backend,
          access,
          project,
          region,
          outputBucket,
          serviceAccount,
        })),
      ).toEqual(
        expectedAliases.map((alias) => ({
          alias,
          backend: alias === "ent" ? "enterprise" : "colab",
          access: "write",
          project: alias === "ent" ? "fixture-proj" : undefined,
          region: alias === "ent" ? "us-central1" : undefined,
          outputBucket: alias === "ent" ? "gs://fixture-bucket" : undefined,
          serviceAccount: alias === "ent" ? "fixture-runner@fixture-proj.iam.gserviceaccount.com" : undefined,
        })),
      )
      expect(reopened.accounts.registration.accounts.map((account) => account.alias)).toEqual(expectedAliases)
      expect(reopened.accounts.registration.accounts.map((account) => account.name)).toEqual(
        expectedAliases.map((alias) => (alias === "default" ? "colab" : `colab-${alias}`)),
      )
      expect([...reopened.registeredServers()]).toEqual(expectedAliases.map((alias) => (alias === "default" ? "colab" : `colab-${alias}`)))
      const stored = storage.get(DYNAMIC_ACCOUNTS_STORAGE_KEY) as readonly { readonly alias: string }[] | undefined
      expect(stored === undefined ? [] : stored.map((entry) => entry.alias)).toEqual(expectedStorage)
      return reopened
    }
    let harness = await open()
    try {
      const before = await harness.call("accounts_list", {})
      const originalEntries = accountEntries(before)
      const originalAliases = accountAliases(before)
      expect(originalAliases).toEqual(["work", "personal", "ent"])
      expect([...storage.keys()]).toEqual([])

      const declinedAdd = await harness.call("accounts_add", structuredClone(COLAB_FIXTURE_INPUTS.accounts_add!)).catch((error: unknown) => error)
      expect(declinedAdd).toBeInstanceOf(DeclaredFailure)
      expect((declinedAdd as DeclaredFailure).data.code).toBe("PERMISSION_DENIED")
      expect([...storage.keys()]).toEqual([])
      await harness.dispose()
      harness = await verifyReopen(originalAliases, originalEntries, [])

      const added = (await harness.call("accounts_add", structuredClone(COLAB_FIXTURE_INPUTS.accounts_add!))) as Record<string, unknown>
      expect(added).toMatchObject({ alias: "fixturetemp", name: "colab-fixturetemp", problems: [] })
      const storedAdded = storage.get(DYNAMIC_ACCOUNTS_STORAGE_KEY) as readonly Record<string, unknown>[]
      expect(storedAdded).toEqual([{ alias: "fixturetemp", profile: { access: "write" }, addedAt: expect.any(String) }])
      expect(storedAdded[0]?.addedAt).toBe(added["addedAt"])
      const listed = await harness.call("accounts_list", {})
      const addedEntries = accountEntries(listed)
      const addedAliases = accountAliases(listed)
      expect(addedAliases).toEqual(["work", "personal", "ent", "fixturetemp"])
      expect(addedEntries.slice(0, 3)).toEqual(originalEntries)
      expect(addedEntries.find((entry) => entry["account"] === "fixturetemp")).toMatchObject({ account: "fixturetemp", server: "colab-fixturetemp", backend: "colab", mode: "interactive", active: false })
      await harness.dispose()
      harness = await verifyReopen(addedAliases, addedEntries, ["fixturetemp"])

      const declinedRemove = await harness.call("accounts_remove", structuredClone(COLAB_FIXTURE_INPUTS.accounts_remove!)).catch((error: unknown) => error)
      expect(declinedRemove).toBeInstanceOf(DeclaredFailure)
      expect((declinedRemove as DeclaredFailure).data.code).toBe("PERMISSION_DENIED")
      expect(storage.get(DYNAMIC_ACCOUNTS_STORAGE_KEY)).toEqual(storedAdded)
      await harness.dispose()
      harness = await verifyReopen(addedAliases, addedEntries, ["fixturetemp"])

      const removed = (await harness.call("accounts_remove", structuredClone(COLAB_FIXTURE_INPUTS.accounts_remove!))) as Record<string, unknown>
      expect(removed).toEqual({ alias: "fixturetemp", name: "colab-fixturetemp", removed: true, problems: [] })
      const listedAfter = await harness.call("accounts_list", {})
      expect(accountAliases(listedAfter)).toEqual(originalAliases)
      expect(accountEntries(listedAfter)).toEqual(originalEntries)
      await harness.dispose()
      harness = await verifyReopen(originalAliases, originalEntries, [])
      evaluator.assertDone()
      for (const world of worlds) {
        expect(world.effects).toEqual([])
        expect(world.attempts).toEqual([])
      }
    } finally {
      await harness.dispose().catch(() => undefined)
    }
  })
})

describe("colab.runs cursor continuation and restart", () => {
  test("two nonempty distinct pages continue across owner, alias, window and terminal-cursor restarts with no lost ids", async () => {
    const root = temporary()
    const work = (events: readonly { readonly external_id: string }[]) => events.map((event) => event.external_id)
    const calls: ExpectedAsk[] = [
      { method: "events_list", account: "work", decision: "approve" },
      { method: "events_list", account: "work", decision: "approve" },
      { method: "events_list", account: "personal", decision: "approve" },
      { method: "events_list", account: "work", decision: "approve" },
      { method: "events_list", account: "work", decision: "approve" },
      { method: "events_list", account: "work", decision: "approve" },
      { method: "events_list", account: "personal", decision: "approve" },
      { method: "events_list", account: "work", decision: "approve" },
      { method: "events_list", account: "work", decision: "approve" },
      { method: "events_list", account: "work", decision: "approve" },
      { method: "events_list", account: "work", decision: "approve" },
      { method: "events_list", account: "personal", decision: "approve" },
    ]
    const evaluator = freshEvaluator(calls)
    let world = openFixtureWorld({ root, access: "all" })
    await seedRun(world, { runId: "run-work-old", account: "work", runtime: COLAB_FIXTURE_RUNTIME, state: "ok", startedAt: "2026-10-01T07:59:00.000Z", endedAt: "2026-10-01T08:00:00.000Z" })
    await seedRun(world, { runId: "run-work-1", account: "work", runtime: COLAB_FIXTURE_RUNTIME, state: "ok", startedAt: "2026-11-20T08:10:00.000Z", endedAt: "2026-11-20T08:11:00.000Z" })
    await seedRun(world, { runId: "run-work-2", account: "work", runtime: COLAB_FIXTURE_RUNTIME, state: "ok", startedAt: "2026-11-20T08:20:00.000Z", endedAt: "2026-11-20T08:21:00.000Z" })
    await seedRun(world, { runId: "run-personal-1", account: "personal", runtime: COLAB_FIXTURE_CLEANUP_RUNTIME, state: "ok", startedAt: "2026-11-20T08:15:00.000Z", endedAt: "2026-11-20T08:16:00.000Z" })
    let harness = await openFixtureHarness(world, { decide: evaluator.decide })
    try {
      const first = (await harness.call("events_list", { account: "work", source: "runs", since: "2026-11-01T00:00:00.000Z", limit: 1 })) as Record<string, unknown>
      const page1 = first["events"] as { external_id: string }[]
      expect(work(page1)).toEqual(["run-work-1"])
      expect(first["more"]).toBe(true)
      const cursor1 = String(first["cursor"])
      expect(cursor1).not.toBe("")
      expect(first["owner"]).toEqual({ id: "mailto:work@example.test", label: "work@example.test" })

      await seedRun(world, { runId: "run-work-3", account: "work", runtime: COLAB_FIXTURE_RUNTIME, state: "ok", startedAt: "2026-11-20T08:30:00.000Z", endedAt: "2026-11-20T08:31:00.000Z" })
      const second = (await harness.call("events_list", { account: "work", source: "runs", since: "2026-11-01T00:00:00.000Z", limit: 1, cursor: cursor1 })) as Record<string, unknown>
      const page2 = second["events"] as { external_id: string }[]
      expect(work(page2)).toEqual(["run-work-2"])
      expect(second["more"]).toBe(true)
      expect(second["gap"]).toBeUndefined()
      const cursor2 = String(second["cursor"])
      expect(cursor2).not.toBe(cursor1)
      expect(cursor2).not.toBe("")

      const wrongAlias = await harness.call("events_list", { account: "personal", source: "runs", cursor: cursor2, limit: 1 }).catch((error: unknown) => error)
      expect(wrongAlias).toBeInstanceOf(DeclaredFailure)
      expect((wrongAlias as DeclaredFailure).data.code).toBe("CURSOR_INVALID")

      const originalEmail = world.auth.emails.get("work")
      world.auth.emails.set("work", "other-owner@example.test")
      const wrongOwner = await harness.call("events_list", { account: "work", source: "runs", cursor: cursor2, limit: 1 }).catch((error: unknown) => error)
      expect(wrongOwner).toBeInstanceOf(DeclaredFailure)
      expect((wrongOwner as DeclaredFailure).data.code).toBe("CURSOR_INVALID")
      if (originalEmail === undefined) world.auth.emails.delete("work")
      else world.auth.emails.set("work", originalEmail)

      await harness.dispose()
      world = openFixtureWorld({ root, access: "all" })
      harness = await openFixtureHarness(world, { decide: evaluator.decide })
      const resumed = (await harness.call("events_list", { account: "work", source: "runs", cursor: cursor2, limit: 10 })) as Record<string, unknown>
      const page3 = resumed["events"] as { external_id: string }[]
      expect(work(page3)).toEqual(["run-work-3"])
      expect(resumed["gap"]).toBeUndefined()
      expect(resumed["owner"]).toEqual({ id: "mailto:work@example.test", label: "work@example.test" })
      const cursor3 = String(resumed["cursor"])
      expect(cursor3).not.toBe(cursor2)

      // The page after the last event ends on a terminal cursor; another fresh process must keep it terminal.
      await harness.dispose()
      world = openFixtureWorld({ root, access: "all" })
      harness = await openFixtureHarness(world, { decide: evaluator.decide })
      const drained = (await harness.call("events_list", { account: "work", source: "runs", cursor: cursor3, limit: 10 })) as { events: unknown[]; gap?: unknown; owner?: unknown }
      expect(drained.events).toEqual([])
      expect(drained.gap).toBeUndefined()
      expect(drained.owner).toEqual({ id: "mailto:work@example.test", label: "work@example.test" })
      const terminalAlias = await harness.call("events_list", { account: "personal", source: "runs", cursor: cursor3, limit: 10 }).catch((error: unknown) => error)
      expect(terminalAlias).toBeInstanceOf(DeclaredFailure)
      expect((terminalAlias as DeclaredFailure).data.code).toBe("CURSOR_INVALID")
      const restoreEmail = world.auth.emails.get("work")
      world.auth.emails.set("work", "other-owner@example.test")
      const terminalOwner = await harness.call("events_list", { account: "work", source: "runs", cursor: cursor3, limit: 10 }).catch((error: unknown) => error)
      expect(terminalOwner).toBeInstanceOf(DeclaredFailure)
      expect((terminalOwner as DeclaredFailure).data.code).toBe("CURSOR_INVALID")
      if (restoreEmail === undefined) world.auth.emails.delete("work")
      else world.auth.emails.set("work", restoreEmail)

      const future = (await harness.call("events_list", { account: "work", source: "runs", since: "2027-01-01T00:00:00.000Z", limit: 100 })) as { events: unknown[]; gap?: unknown }
      expect(future.events).toEqual([])
      expect(future.gap).toBeUndefined()
      const wide = (await harness.call("events_list", { account: "work", source: "runs", since: "2026-09-01T00:00:00.000Z", limit: 100 })) as { events: { external_id: string }[] }
      expect(work(wide.events)).toEqual(["run-work-old", "run-work-1", "run-work-2", "run-work-3"])
      const fresh = (await harness.call("events_list", { account: "work", source: "runs", since: "2026-11-01T00:00:00.000Z", limit: 100 })) as { events: { external_id: string }[] }
      const delivered = [...work(page1), ...work(page2), ...work(page3)]
      expect(new Set(delivered).size).toBe(delivered.length)
      expect(work(fresh.events)).toEqual(["run-work-1", "run-work-2", "run-work-3"])
      const personal = (await harness.call("events_list", { account: "personal", source: "runs", since: "2026-11-01T00:00:00.000Z", limit: 100 })) as { events: { external_id: string }[] }
      expect(work(personal.events)).toEqual(["run-personal-1"])
      evaluator.assertDone()
    } finally {
      await harness.dispose().catch(() => undefined)
    }
  })
})
