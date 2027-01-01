/**
 * Real Colab plugin callbacks over the faithful public registration harness and the durable fixture world.
 *
 * Every declared action preview/commit pair is driven through the real handler table, dynamic accounts controller and
 * contract register: exact payload, decline, approval, replay with no duplicate attempt, restart replay, disposable
 * filesystem validation for notebook and download operations, host-local dynamic account add and remove with storage,
 * and durable `colab.runs` cursor pages across owner, alias and restart boundaries.
 */
import { createHash } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { afterEach, describe, expect, test } from "vitest"
import { DYNAMIC_ACCOUNTS_STORAGE_KEY } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { OPERATIONS } from "../../src/domain/actions.js"
import { manifest } from "../../src/manifest.js"
import { DeclaredFailure } from "../support/register-harness.js"
import { effectProblems } from "../support/synthetic-effects.js"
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

const directories: string[] = []

function temporary(): string {
  const directory = mkdtempSync(join(tmpdir(), "colab-fixture-"))
  directories.push(directory)
  return directory
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function filesOf(root: string): Record<string, string> {
  const found: Record<string, string> = {}
  if (!existsSync(root)) return found
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile()) found[relative(root, path).split("\\").join("/")] = readFileSync(path).toString("base64")
    }
  }
  walk(root)
  return found
}

const contentOf = (file: string): string => Buffer.from(file, "base64").toString("utf8")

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

interface ActionCase {
  readonly id: string
  readonly preview: string
  readonly commit: string
  readonly expectedKey: string
  readonly account: string
  readonly input: Record<string, unknown>
  readonly prepare?: (world: FixtureWorld) => Promise<void>
  readonly expectedDetail: Record<string, unknown>
  readonly observe?: (world: FixtureWorld, beforeFiles: Record<string, string>) => Promise<{
    readonly effects: FixtureEffect[]
    readonly afterState: Record<string, unknown>
  }> | {
    readonly effects: FixtureEffect[]
    readonly afterState: Record<string, unknown>
  }
  readonly verify: (answer: Record<string, unknown>, world: FixtureWorld, afterFiles: Record<string, string>) => void
}

const cases: readonly ActionCase[] = [
  {
    id: "colab.write",
    preview: "plan_write",
    commit: "write",
    expectedKey: "write",
    account: "ent",
    input: COLAB_FIXTURE_INPUTS["plan_write"]!,
    expectedDetail: { scheduleName: COLAB_FIXTURE_SCHEDULE_RESUME, from: "PAUSED", to: "ACTIVE" },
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
    input: COLAB_FIXTURE_INPUTS["plan_delete"]!,
    expectedDetail: { jobName: COLAB_FIXTURE_JOB_DELETE },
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
    input: COLAB_FIXTURE_INPUTS["plan_edit"]!,
    expectedDetail: { path: COLAB_FIXTURE_EDIT_PATH, content: COLAB_FIXTURE_EDIT_CONTENT },
    observe(world, beforeFiles) {
      const afterFiles = filesOf(world.directory)
      const changed = Object.keys(afterFiles).filter((path) => afterFiles[path] !== beforeFiles[path] && beforeFiles[path] === undefined)
      expect(changed).toEqual([COLAB_FIXTURE_EDIT_PATH])
      const content = contentOf(afterFiles[COLAB_FIXTURE_EDIT_PATH]!)
      const effects: FixtureEffect[] = [
        {
          operation: OPERATIONS.localEdit,
          account: "work",
          target: changed[0]!,
          detail: { path: changed[0]!, content },
        },
      ]
      return {
        effects,
        afterState: setPath(world.snapshot(), ["workspace", "work", "notebooks", changed[0]!], content),
      }
    },
    verify(answer, world, afterFiles) {
      expect(answer).toMatchObject({ state: "ok", path: COLAB_FIXTURE_EDIT_PATH, output: { state: "ok", path: COLAB_FIXTURE_EDIT_PATH, cells: 0 } })
      expect(answer["hash"]).toBe(sha256Tag(COLAB_FIXTURE_EDIT_CONTENT))
      expect(contentOf(afterFiles[COLAB_FIXTURE_EDIT_PATH]!)).toBe(COLAB_FIXTURE_EDIT_CONTENT)
      expect(JSON.parse(readFileSync(join(world.directory, COLAB_FIXTURE_EDIT_PATH), "utf8"))).toEqual({ cells: [], metadata: {}, nbformat: 4, nbformat_minor: 5 })
      expect(afterFiles).toBeDefined()
    },
  },
  {
    id: "colab.run",
    preview: "plan_run",
    commit: "run",
    expectedKey: "run",
    account: "work",
    input: COLAB_FIXTURE_INPUTS["plan_run"]!,
    prepare: async (world) => {
      await seedRuntime(world, "work", COLAB_FIXTURE_RUNTIME)
    },
    expectedDetail: { runtime: COLAB_FIXTURE_RUNTIME, session: "oc-0123456789abcdef0123456789abcdef-scratch", code: "print('fixture')" },
    verify(answer) {
      expect(answer).toMatchObject({ state: "ok", output: { state: "ok", runtime: COLAB_FIXTURE_RUNTIME, cells: [{ state: "ok" }] } })
      expect(answer["output"]).toMatchObject({ state: "ok", cells: [{ id: "code", state: "ok" }] })
    },
  },
  {
    id: "colab.cancel",
    preview: "plan_cancel",
    commit: "cancel",
    expectedKey: "cancel",
    account: "work",
    input: COLAB_FIXTURE_INPUTS["plan_cancel"]!,
    prepare: async (world) => {
      await seedRuntime(world, "work", COLAB_FIXTURE_RUNTIME)
      await seedRun(world, { runId: COLAB_FIXTURE_RUN, account: "work", runtime: COLAB_FIXTURE_RUNTIME, state: "running" })
    },
    expectedDetail: { runtime: COLAB_FIXTURE_RUNTIME, session: `oc-0123456789abcdef0123456789abcdef-${COLAB_FIXTURE_RUN}` },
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
    input: COLAB_FIXTURE_INPUTS["plan_upload"]!,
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
    input: COLAB_FIXTURE_INPUTS["plan_download"]!,
    prepare: async (world) => {
      await seedRuntime(world, "work", COLAB_FIXTURE_RUNTIME)
    },
    expectedDetail: { path: COLAB_FIXTURE_DOWNLOAD_PATH, content: COLAB_FIXTURE_DOWNLOAD_CONTENT },
    observe(world, beforeFiles) {
      const afterFiles = filesOf(world.directory)
      const changed = Object.keys(afterFiles).filter((path) => afterFiles[path] !== beforeFiles[path])
      expect(changed).toEqual([COLAB_FIXTURE_DOWNLOAD_PATH])
      const content = contentOf(afterFiles[COLAB_FIXTURE_DOWNLOAD_PATH]!)
      return {
        effects: [
          {
            operation: "filesystem.write",
            account: "work",
            target: changed[0]!,
            detail: { path: changed[0]!, content },
          },
        ],
        afterState: setPath(world.snapshot(), ["workspace", "work", "downloads", changed[0]!], content),
      }
    },
    verify(answer, world, afterFiles) {
      expect(answer).toMatchObject({
        state: "ok",
        output: {
          state: "ok",
          path: COLAB_FIXTURE_DOWNLOAD_PATH,
          bytes: Buffer.byteLength(COLAB_FIXTURE_DOWNLOAD_CONTENT),
          sha256: sha256(COLAB_FIXTURE_DOWNLOAD_CONTENT),
        },
      })
      expect(contentOf(afterFiles[COLAB_FIXTURE_DOWNLOAD_PATH]!)).toBe(COLAB_FIXTURE_DOWNLOAD_CONTENT)
      expect(readFileSync(join(world.directory, COLAB_FIXTURE_DOWNLOAD_PATH), "utf8")).toBe(COLAB_FIXTURE_DOWNLOAD_CONTENT)
    },
  },
  {
    id: "colab.pause",
    preview: "plan_pause",
    commit: "pause",
    expectedKey: "pause",
    account: "ent",
    input: COLAB_FIXTURE_INPUTS["plan_pause"]!,
    expectedDetail: { scheduleName: COLAB_FIXTURE_SCHEDULE_PAUSE, from: "ACTIVE", to: "PAUSED" },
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
    input: COLAB_FIXTURE_INPUTS["plan_cleanup"]!,
    prepare: async (world) => {
      await seedRuntime(world, "personal", COLAB_FIXTURE_CLEANUP_RUNTIME)
    },
    expectedDetail: { runtimeId: COLAB_FIXTURE_CLEANUP_RUNTIME },
    verify(answer) {
      expect(answer).toMatchObject({ released: [COLAB_FIXTURE_CLEANUP_RUNTIME], blocked: [], failed: [] })
      expect(String(answer["report"])).toContain("Colab cleanup")
      expect(answer["output"]).toEqual({ report: answer["report"], released: [COLAB_FIXTURE_CLEANUP_RUNTIME], blocked: [], failed: [] })
    },
  },
]

describe("all nine Colab plan/commit pairs over the real registered handlers", () => {
  for (const entry of cases) {
    test(`${entry.id}: preview writes nothing; decline and approval count one attempt; replay after restart changes nothing`, async () => {
      const root = temporary()
      const world = openFixtureWorld({ root, access: "ask-changes" })
      if (entry.prepare !== undefined) await entry.prepare(world)
      const beforeState = world.snapshot()
      const beforeFiles = filesOf(world.directory)
      let harness = await openFixtureHarness(world)
      try {
        const planned = (await harness.call(entry.preview, structuredClone(entry.input))) as Record<string, unknown>
        expect(planned["method"]).toBe(entry.commit)
        expect(planned["trust"]).toBe("untrusted")
        const planId = String(planned["planId"])
        expect(planId).not.toBe("")
        expect(world.effects).toEqual([])
        expect(world.attempts).toEqual([])
        expect(world.snapshot()).toEqual(beforeState)
        expect(filesOf(world.directory)).toEqual(beforeFiles)

        const refuses = (): never => {
          throw new Error("the person declined")
        }
        harness.setDecide(refuses)
        const asksBeforeDecline = harness.asks.length
        const declined = await harness.call(entry.commit, { planId }).catch((error: unknown) => error)
        expect(declined).toBeInstanceOf(DeclaredFailure)
        expect((declined as DeclaredFailure).data.code).toBe("PERMISSION_DENIED")
        expect(harness.asks.slice(asksBeforeDecline).map((ask) => ask.action)).toEqual([`colab.${entry.commit}`])
        expect(world.effects).toEqual([])
        expect(world.attempts).toEqual([])
        expect(world.snapshot()).toEqual(beforeState)
        expect(filesOf(world.directory)).toEqual(beforeFiles)

        harness.setDecide(undefined)
        const asksBeforeApprove = harness.asks.length
        const approved = (await harness.call(entry.commit, { planId })) as Record<string, unknown>
        expect(harness.asks.slice(asksBeforeApprove).map((ask) => ask.action)).toEqual([`colab.${entry.commit}`])
        const observed = entry.observe !== undefined ? await entry.observe(world, beforeFiles) : { effects: [...world.effects], afterState: world.snapshot() }
        const expected = COLAB_FIXTURE_EXPECTED_EFFECTS[entry.expectedKey]
        expect(effectProblems(observed.effects, beforeState, observed.afterState, expected), entry.id).toEqual([])
        for (const item of observed.effects) expect(item.account).toBe(entry.account)
        expect(observed.effects[0]?.detail, `${entry.id} payload`).toEqual(entry.expectedDetail)
        expect(observed.afterState).not.toEqual(beforeState)
        const afterFiles = filesOf(world.directory)
        entry.verify(approved, world, afterFiles)
        if (!entry.observe) {
          expect(world.effects).toHaveLength(1)
          expect(world.attempts).toHaveLength(1)
          expect(world.attempts[0]).toEqual(world.effects[0])
        }
        const stateAfterApproved = world.snapshot()
        const filesAfterApproved = filesOf(world.directory)
        const effectsAfterApproved = world.effects.length
        const attemptsAfterApproved = world.attempts.length

        harness.setDecide(refuses)
        const refusedReplay = await harness.call(entry.commit, { planId }).catch((error: unknown) => error)
        expect(refusedReplay).toBeInstanceOf(DeclaredFailure)
        expect((refusedReplay as DeclaredFailure).data.code).toBe("PERMISSION_DENIED")
        expect(world.snapshot()).toEqual(stateAfterApproved)
        expect(filesOf(world.directory)).toEqual(filesAfterApproved)
        expect(world.effects).toHaveLength(effectsAfterApproved)
        expect(world.attempts).toHaveLength(attemptsAfterApproved)

        harness.setDecide(undefined)
        const replayed = (await harness.call(entry.commit, { planId })) as Record<string, unknown>
        expect(replayed, `${entry.id} replay response`).toEqual(approved)
        expect(world.snapshot()).toEqual(stateAfterApproved)
        expect(filesOf(world.directory)).toEqual(filesAfterApproved)
        expect(world.effects).toHaveLength(effectsAfterApproved)
        expect(world.attempts).toHaveLength(attemptsAfterApproved)

        await harness.dispose()
        const reopened = openFixtureWorld({ root, access: "ask-changes" })
        harness = await openFixtureHarness(reopened)
        const restarted = (await harness.call(entry.commit, { planId })) as Record<string, unknown>
        expect(restarted, `${entry.id} restart replay`).toEqual(approved)
        expect(reopened.snapshot()).toEqual(stateAfterApproved)
        expect(filesOf(reopened.directory)).toEqual(filesAfterApproved)
        expect(reopened.effects).toEqual([])
        expect(reopened.attempts).toEqual([])
      } finally {
        await harness.dispose().catch(() => undefined)
      }
    })
  }

  test("malformed input, unknown plan, wrong commit account and wrong plan category refuse before any effect or task write", async () => {
    const root = temporary()
    const world = openFixtureWorld({ root, access: "ask-changes" })
    const harness = await openFixtureHarness(world)
    try {
      const beforeState = world.snapshot()
      const beforeFiles = filesOf(world.directory)
      const extra = await harness.call("plan_edit", { ...structuredClone(COLAB_FIXTURE_INPUTS["plan_edit"]!), __extra: true }).catch((error: unknown) => error)
      expect(extra).toBeInstanceOf(DeclaredFailure)
      expect((extra as DeclaredFailure).data.code).toBe("INPUT_INVALID")
      const wrongAction = await harness.call("plan_write", { account: "ent", action: "job.delete", params: { job: COLAB_FIXTURE_JOB_DELETE } }).catch((error: unknown) => error)
      expect(wrongAction).toBeInstanceOf(DeclaredFailure)
      expect((wrongAction as DeclaredFailure).data.code).toBe("PLAN_INVALID")
      const unknownPlan = await harness.call("edit", { planId: "plan_unknown_fixture" }).catch((error: unknown) => error)
      expect(unknownPlan).toBeInstanceOf(DeclaredFailure)
      expect((unknownPlan as DeclaredFailure).data.code).toBe("PLAN_INVALID")
      const editPlan = (await harness.call("plan_edit", structuredClone(COLAB_FIXTURE_INPUTS["plan_edit"]!))) as { planId: string }
      const wrongAccount = await harness.call("edit", { planId: editPlan.planId, account: "personal" }).catch((error: unknown) => error)
      expect(wrongAccount).toBeInstanceOf(DeclaredFailure)
      expect(["ACCOUNT_MISMATCH", "PLAN_INVALID", "PERMISSION_DENIED", "INPUT_INVALID"]).toContain((wrongAccount as DeclaredFailure).data.code)
      const wrongCommit = await harness.call("edit", { planId: editPlan.planId, account: "ent" }).catch((error: unknown) => error)
      expect(wrongCommit).toBeInstanceOf(DeclaredFailure)
      expect(world.effects).toEqual([])
      expect(world.attempts).toEqual([])
      expect(world.snapshot()).toEqual(beforeState)
      expect(filesOf(world.directory)).toEqual(beforeFiles)
    } finally {
      await harness.dispose()
    }
  })
})

describe("host-local dynamic accounts with storage and actual listing", () => {
  test("decline keeps storage and listing; approval adds and removes one alias while siblings stay identical and no provider call happens", async () => {
    const root = temporary()
    const world = openFixtureWorld({ root, access: "all" })
    const storage = new Map<string, unknown>()
    const harness = await openFixtureHarness(world, { storage, syncAccounts: true })
    try {
      const before = await harness.call("accounts_list", {})
      const originalEntries = accountEntries(before)
      const originalAliases = accountAliases(before)
      expect(originalAliases).toEqual(["work", "personal", "ent"])
      expect([...storage.keys()]).toEqual([])
      expect(world.effects).toEqual([])
      expect(world.attempts).toEqual([])

      const refuses = (): never => {
        throw new Error("the person declined")
      }
      harness.setDecide(refuses)
      const declinedAdd = await harness.call("accounts_add", structuredClone(COLAB_FIXTURE_INPUTS["accounts_add"]!)).catch((error: unknown) => error)
      expect(declinedAdd).toBeInstanceOf(DeclaredFailure)
      expect((declinedAdd as DeclaredFailure).data.code).toBe("PERMISSION_DENIED")
      expect([...storage.keys()]).toEqual([])
      harness.setDecide(undefined)
      expect(accountAliases(await harness.call("accounts_list", {}))).toEqual(originalAliases)
      expect(accountEntries(await harness.call("accounts_list", {}))).toEqual(originalEntries)

      harness.setDecide(undefined)
      const added = (await harness.call("accounts_add", structuredClone(COLAB_FIXTURE_INPUTS["accounts_add"]!))) as Record<string, unknown>
      expect(added).toMatchObject({ alias: "fixturetemp", name: "colab-fixturetemp", problems: [] })
      const stored = storage.get(DYNAMIC_ACCOUNTS_STORAGE_KEY) as readonly { readonly alias: string }[]
      expect(stored.map((entry) => entry.alias)).toEqual(["fixturetemp"])
      const listed = await harness.call("accounts_list", {})
      expect(accountAliases(listed)).toEqual(["work", "personal", "ent", "fixturetemp"])
      const addedEntry = accountEntries(listed).find((entry) => entry["account"] === "fixturetemp")
      expect(addedEntry).toMatchObject({ account: "fixturetemp", server: "colab-fixturetemp", backend: "colab", mode: "interactive", active: false })
      expect(accountEntries(listed).slice(0, 3)).toEqual(originalEntries)

      harness.setDecide(refuses)
      const declinedRemove = await harness.call("accounts_remove", structuredClone(COLAB_FIXTURE_INPUTS["accounts_remove"]!)).catch((error: unknown) => error)
      expect(declinedRemove).toBeInstanceOf(DeclaredFailure)
      expect((declinedRemove as DeclaredFailure).data.code).toBe("PERMISSION_DENIED")
      harness.setDecide(undefined)
      expect(accountAliases(await harness.call("accounts_list", {}))).toEqual(["work", "personal", "ent", "fixturetemp"])
      expect(storage.get(DYNAMIC_ACCOUNTS_STORAGE_KEY)).toEqual(stored)
      const removed = (await harness.call("accounts_remove", structuredClone(COLAB_FIXTURE_INPUTS["accounts_remove"]!))) as Record<string, unknown>
      expect(removed).toEqual({ alias: "fixturetemp", name: "colab-fixturetemp", removed: true, problems: [] })
      const listedAfter = await harness.call("accounts_list", {})
      expect(accountAliases(listedAfter)).toEqual(originalAliases)
      expect(accountEntries(listedAfter)).toEqual(originalEntries)
      const storedAfter = storage.get(DYNAMIC_ACCOUNTS_STORAGE_KEY) as readonly { readonly alias: string }[] | undefined
      expect(storedAfter === undefined || storedAfter.every((entry) => entry.alias !== "fixturetemp")).toBe(true)
      expect(world.effects).toEqual([])
      expect(world.attempts).toEqual([])
    } finally {
      await harness.dispose()
    }
  })
})

describe("colab.runs cursor continuation and restart", () => {
  test("two nonempty distinct pages continue after restart with no lost ids and reject wrong alias and owner", async () => {
    const root = temporary()
    let world = openFixtureWorld({ root, access: "all" })
    await seedRun(world, { runId: "run-work-1", account: "work", runtime: COLAB_FIXTURE_RUNTIME, state: "ok", startedAt: "2026-11-20T08:10:00.000Z", endedAt: "2026-11-20T08:11:00.000Z" })
    await seedRun(world, { runId: "run-work-2", account: "work", runtime: COLAB_FIXTURE_RUNTIME, state: "ok", startedAt: "2026-11-20T08:20:00.000Z", endedAt: "2026-11-20T08:21:00.000Z" })
    await seedRun(world, { runId: "run-personal-1", account: "personal", runtime: COLAB_FIXTURE_CLEANUP_RUNTIME, state: "ok", startedAt: "2026-11-20T08:15:00.000Z", endedAt: "2026-11-20T08:16:00.000Z" })
    let harness = await openFixtureHarness(world)
    let cursor2 = ""
    let firstIds: string[] = []
    try {
      const first = (await harness.call("events_list", { account: "work", source: "runs", since: "2026-11-01T00:00:00.000Z", limit: 1 })) as Record<string, unknown>
      const page1 = first["events"] as { external_id: string }[]
      expect(page1.map((event) => event.external_id)).toEqual(["run-work-1"])
      expect(first["more"]).toBe(true)
      const cursor1 = String(first["cursor"])
      expect(cursor1).not.toBe("")
      expect(first["owner"]).toEqual({ id: "mailto:work@example.test", label: "work@example.test" })
      firstIds = page1.map((event) => event.external_id)

      await seedRun(world, { runId: "run-work-3", account: "work", runtime: COLAB_FIXTURE_RUNTIME, state: "ok", startedAt: "2026-11-20T08:30:00.000Z", endedAt: "2026-11-20T08:31:00.000Z" })
      const second = (await harness.call("events_list", { account: "work", source: "runs", since: "2026-11-01T00:00:00.000Z", limit: 1, cursor: cursor1 })) as Record<string, unknown>
      const page2 = second["events"] as { external_id: string }[]
      expect(page2.map((event) => event.external_id)).toEqual(["run-work-2"])
      expect(second["more"]).toBe(true)
      expect(second["gap"]).toBeUndefined()
      cursor2 = String(second["cursor"])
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
      harness = await openFixtureHarness(world)
      const resumed = (await harness.call("events_list", { account: "work", source: "runs", cursor: cursor2, limit: 10 })) as Record<string, unknown>
      const page3 = resumed["events"] as { external_id: string }[]
      expect(page3.map((event) => event.external_id)).toEqual(["run-work-3"])
      expect(resumed["gap"]).toBeUndefined()
      expect(resumed["owner"]).toEqual({ id: "mailto:work@example.test", label: "work@example.test" })
      const cursor3 = String(resumed["cursor"])
      const drained = (await harness.call("events_list", { account: "work", source: "runs", cursor: cursor3, limit: 10 })) as { events: unknown[]; gap?: unknown }
      expect(drained.events).toEqual([])
      expect(drained.gap).toBeUndefined()

      const fresh = (await harness.call("events_list", { account: "work", source: "runs", since: "2026-11-01T00:00:00.000Z", limit: 100 })) as { events: { external_id: string }[] }
      const ids = [...firstIds, ...page2.map((event) => event.external_id), ...page3.map((event) => event.external_id)]
      expect(new Set(ids).size).toBe(ids.length)
      expect(fresh.events.map((event) => event.external_id)).toEqual(["run-work-1", "run-work-2", "run-work-3"])
      expect(ids).toEqual(["run-work-1", "run-work-2", "run-work-3"])
      const personal = (await harness.call("events_list", { account: "personal", source: "runs", since: "2026-11-01T00:00:00.000Z", limit: 100 })) as { events: { external_id: string }[] }
      expect(personal.events.map((event) => event.external_id)).toEqual(["run-personal-1"])
    } finally {
      await harness.dispose().catch(() => undefined)
    }
  })
})
