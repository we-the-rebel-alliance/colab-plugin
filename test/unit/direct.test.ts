/**
 * The seven direct change tools' previews bind the commit to what the person saw: `plan_run` to the exact cells and
 * their sha256, `plan_edit` to the notebook's hash, `plan_upload` to each file's content hash. A change between the
 * preview and the commit is refused (`PLAN_INVALID`), so a commit never runs code or sends a file the preview did not
 * show.
 */
import { generateKeyPairSync } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, test } from "vitest"
import { signGrant } from "@we-the-rebel-alliance/plugin-contract/grant"
import { manifestHash } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { register, type MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import type { RuntimeRecord } from "../../src/provider/ports.js"
import { accountsFor } from "../../src/accounts.js"
import { notebookHash } from "../../src/provider/notebooks/model.js"
import { createHandlers } from "../../src/handlers/index.js"
import { manifest, pkg, version } from "../../src/manifest.js"
import { fakeDeps } from "../fakes/index.js"
import { silentAccountEvents } from "../support/account-events.js"
import { DeclaredFailure, grantHarness } from "../support/register-harness.js"

const directory = mkdtempSync(join(tmpdir(), "colab-direct-"))
afterAll(() => rmSync(directory, { recursive: true, force: true }))

const call = (plan?: unknown) => ({
  sessionID: "ses_direct",
  agent: "build",
  messageID: "msg_direct",
  id: "call_direct",
  signal: new AbortController().signal,
  account: "work",
  bus: { name: "colab", emit: async () => ({ ok: true as const }) },
  access: { rules: [] },
  unguardedAgents: async () => [],
  progress: async () => undefined,
  door: "rpc" as const,
  ...(plan === undefined ? {} : { plan }),
}) as unknown as MethodCall

const RUNTIME: RuntimeRecord = {
  id: "oc-direct",
  account: "work",
  backend: "colab",
  spec: { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" },
  createdAt: "2026-11-17T08:00:00.000Z",
  nonce: "0123456789abcdef0123456789abcdef",
  keep: ["/content/outputs/**"],
  lease: { releaseAfterIdleMinutes: 20, maxHours: 4 },
  state: "ready",
  tier: "SUBSCRIPTION_TIER_FREE",
  calibration: { hiddenPathsVisible: false, baselineConnections: {}, probeKernel: { id: "k", executionCount: 1, startMs: 1, rttMs: 1 }, snippetVersion: "test", at: "2026-11-17T08:00:10.000Z" },
}

function notebook(sources: readonly string[]): string {
  return JSON.stringify({
    cells: sources.map((source, index) => ({ cell_type: "code", execution_count: null, id: `c${index}`, metadata: {}, outputs: [], source: [source] })),
    metadata: {},
    nbformat: 4,
    nbformat_minor: 5,
  })
}

async function table() {
  const options = { access: "all", accounts: { work: { access: "write" } } }
  const { deps, fakes } = fakeDeps({ options, directory })
  await deps.ledger.putRuntime(RUNTIME)
  const handlers = createHandlers({ deps, manifest, version, hostVersion: "2.6.7", profiles: accountsFor(manifest, options), problems: [], accountEvents: silentAccountEvents })
  return { deps, fakes, handlers }
}

const GRANT_NOW = 1_800_000_000
const GRANT_HASH = manifestHash(manifest)
const GRANT_KID = "host_direct_2026"
const GRANT_CONSUMER = "consumer:colab-direct"

/** The same handler table behind the real register and plan store, with a synthetic host grant for RPC commits. */
async function registered() {
  const options = { access: "all", accounts: { work: { access: "write" } } }
  const { deps, fakes } = fakeDeps({ options, directory })
  await deps.ledger.putRuntime(RUNTIME)
  const handlers = createHandlers({ deps, manifest, version, hostVersion: "2.6.7", profiles: accountsFor(manifest, options), problems: [], accountEvents: silentAccountEvents })
  const harness = grantHarness({ access: "all", accounts: options.accounts })
  const { privateKey, publicKey } = generateKeyPairSync("ed25519")
  const journal = new Set<string>()
  const grant = {
    keys: { keys: { [GRANT_KID]: publicKey } },
    audience: pkg.name,
    store: {
      async consume(claims: { readonly jti: string }) {
        if (journal.has(claims.jti)) return false
        journal.add(claims.jti)
        return true
      },
    },
    now: () => GRANT_NOW,
  }
  const registration = await register(harness.ctx, manifest, handlers, { grant })
  return { deps, fakes, harness, registration, privateKey }
}

/** Commit one upload plan over RPC with a host-signed grant for the exact `{ planId }` input. */
function uploadWithGrant(
  harness: ReturnType<typeof grantHarness>,
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"],
  planId: string,
): Promise<unknown> {
  const input = { planId }
  const grant = signGrant({
    key: privateKey,
    kid: GRANT_KID,
    audience: pkg.name,
    consumer: GRANT_CONSUMER,
    capability: "colab.upload",
    account: "work",
    act: "colab.upload",
    manifest: GRANT_HASH,
    iat: GRANT_NOW - 5,
    exp: GRANT_NOW + 55,
    jti: `jti_upload_${planId}`,
    input,
    cfm: true,
  })
  return harness.call("upload", { sessionID: "s1", input, grant, consumer: GRANT_CONSUMER })
}

async function declaredFailureOf(call: Promise<unknown>): Promise<DeclaredFailure> {
  const failure = await call.then(
    () => undefined,
    (error: unknown) => error,
  )
  expect(failure).toBeInstanceOf(DeclaredFailure)
  return failure as DeclaredFailure
}

function makeDataset(name: string, count: number): number {
  const folder = join(directory, name)
  mkdirSync(folder, { recursive: true })
  let total = 0
  for (let index = 0; index < count; index += 1) {
    const bytes = `id,value\n${index},${index * 2}\n`
    total += Buffer.byteLength(bytes)
    writeFileSync(join(folder, `sample-${String(index).padStart(4, "0")}.csv`), bytes)
  }
  return total
}

const planOf = (answer: unknown) => (answer as { plan: unknown }).plan

describe("a direct change commits only what its preview showed", () => {
  test("plan_run names the cells and their hashes, and a notebook edit between plan and run is refused", async () => {
    const { fakes, handlers } = await table()
    writeFileSync(join(directory, "run.ipynb"), notebook(["print(1)", "print(2)"]))
    fakes.notebooks.set("run.ipynb", [{ id: "c0", source: "print(1)" }, { id: "c1", source: "print(2)" }])
    const planned = (await handlers.plan_run!.run({ runtime: RUNTIME.id, notebook: { path: "run.ipynb" } }, call())) as Record<string, unknown>
    expect(planned.method).toBe("run")
    const preview = planned.output as { cells: unknown[]; allCells: { id: string; sha256: string }[] }
    expect(preview.allCells).toHaveLength(2)
    expect(preview.allCells[0]!.sha256).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(JSON.stringify(preview.cells)).toContain("print(1)")

    // The notebook moves after the person saw the preview: the commit refuses and runs nothing.
    writeFileSync(join(directory, "run.ipynb"), notebook(["print(1)", "print(999)"]))
    fakes.notebooks.set("run.ipynb", [{ id: "c0", source: "print(1)" }, { id: "c1", source: "print(999)" }])
    const refused = (await handlers.run!.run({}, call(planOf({ plan: planned }))).catch((error: unknown) => error)) as { refusal?: { code?: string } }
    expect(refused.refusal?.code).toBe("PLAN_INVALID")
  })

  test("plan_run with an explicit selector binds only those cells, and a changed selected cell is refused", async () => {
    const { fakes, handlers } = await table()
    writeFileSync(join(directory, "selected.ipynb"), notebook(["print(1)", "print(2)"]))
    fakes.notebooks.set("selected.ipynb", [{ id: "c0", source: "print(1)" }, { id: "c1", source: "print(2)" }])
    const planned = (await handlers.plan_run!.run({ runtime: RUNTIME.id, notebook: { path: "selected.ipynb" }, cells: ["c0"] }, call())) as Record<string, unknown>
    expect((planned.output as { allCells: unknown[] }).allCells).toHaveLength(1)
    // Changing the cell that was not selected is not a change to what the preview showed: the plan still commits.
    writeFileSync(join(directory, "selected.ipynb"), notebook(["print(1)", "print(3)"]))
    fakes.notebooks.set("selected.ipynb", [{ id: "c0", source: "print(1)" }, { id: "c1", source: "print(3)" }])
    const committed = (await handlers.run!.run({}, call(planOf({ plan: planned }))).catch((error: unknown) => error)) as { state?: string; refusal?: { code?: string } }
    expect(committed.refusal).toBeUndefined()
    expect(committed.state).toBe("ok")
    // Changing the cell that was selected is a change to what the preview showed: the original plan refuses.
    const selected = (await handlers.plan_run!.run({ runtime: RUNTIME.id, notebook: { path: "selected.ipynb" }, cells: ["c0"] }, call())) as Record<string, unknown>
    writeFileSync(join(directory, "selected.ipynb"), notebook(["print(4)", "print(3)"]))
    fakes.notebooks.set("selected.ipynb", [{ id: "c0", source: "print(4)" }, { id: "c1", source: "print(3)" }])
    const refused = (await handlers.run!.run({}, call(planOf({ plan: selected }))).catch((error: unknown) => error)) as { refusal?: { code?: string } }
    expect(refused.refusal?.code).toBe("PLAN_INVALID")
  })

  test("plan_edit binds the notebook hash, and the edit after a change is refused", async () => {
    const { handlers } = await table()
    writeFileSync(join(directory, "edit.ipynb"), notebook(["print(1)"]))
    const planned = (await handlers.plan_edit!.run({ path: "edit.ipynb", ifHash: notebookHash(readFileSync(join(directory, "edit.ipynb"))), ops: [{ op: "clearOutputs" }] }, call())) as Record<string, unknown>
    writeFileSync(join(directory, "edit.ipynb"), notebook(["print(2)"]))
    const refused = (await handlers.edit!.run({}, call(planOf({ plan: planned }))).catch((error: unknown) => error)) as { refusal?: { code?: string } }
    expect(refused.refusal?.code).toBe("PLAN_INVALID")
  })

  test("plan_upload binds each file's hash, and a changed file is refused", async () => {
    const { handlers } = await table()
    writeFileSync(join(directory, "data.csv"), "value\n1,2,3\n")
    const planned = (await handlers.plan_upload!.run({ runtime: RUNTIME.id, path: "data.csv" }, call())) as Record<string, unknown>
    const files = (planned.output as { files: { sha256: string }[] }).files
    expect(files[0]!.sha256).toMatch(/^sha256:[0-9a-f]{64}$/)
    writeFileSync(join(directory, "data.csv"), "value\n9,9,9\n")
    const refused = (await handlers.upload!.run({}, call(planOf({ plan: planned }))).catch((error: unknown) => error)) as { refusal?: { code?: string } }
    expect(refused.refusal?.code).toBe("PLAN_INVALID")
  })

  test("plan_cancel binds the run's state, and a run that ended after the preview is refused", async () => {
    const { deps, handlers } = await table()
    await deps.ledger.putRun({
      runId: "run-bind",
      account: "work",
      backend: "colab",
      state: "running",
      runtime: RUNTIME.id,
      startedAt: "2026-11-17T08:00:00.000Z",
      cellIds: [],
      outputPaths: [],
    })
    const planned = (await handlers.plan_cancel!.run({ runId: "run-bind" }, call())) as Record<string, unknown>
    expect(planned.method).toBe("cancel")
    expect(planned.output).toMatchObject({ runId: "run-bind", state: "running", action: "interrupted" })
    const current = await deps.ledger.getRun("run-bind")
    await deps.ledger.putRun({ ...current!, state: "ok", endedAt: "2026-11-17T08:01:00.000Z" })
    const refused = (await handlers.cancel!.run({}, call(planOf({ plan: planned }))).catch((error: unknown) => error)) as { refusal?: { code?: string } }
    expect(refused.refusal?.code).toBe("PLAN_INVALID")
  })

  test("plan_download names the file it writes, and refuses only an existing target file", async () => {
    const { fakes, handlers } = await table()
    // A previous download has already made the work folder: the next plan checks the file, not the folder.
    mkdirSync(join(directory, ".colab", "files"), { recursive: true })
    fakes.drive.files.set("file-1", {
      file: { id: "file-1", name: "downloaded.ipynb", mimeType: "application/x-ipynb+json", headRevisionId: "rev-1", ownedByMe: true },
      bytes: new Uint8Array(),
    })
    const drive = (await handlers.plan_download!.run({ drive: "file-1" }, call())) as Record<string, unknown>
    expect((drive.output as { to: string }).to).toBe(".colab/files/downloaded.ipynb")
    expect((drive.output as { replaces: boolean }).replaces).toBe(false)
    const gcs = (await handlers.plan_download!.run({ gcs: "gs://bucket/x.ipynb" }, call())) as Record<string, unknown>
    expect((gcs.output as { to: string }).to).toBe(".colab/files/x.ipynb")
    // The target file itself existing needs overwrite: true; the folder above it does not.
    writeFileSync(join(directory, ".colab", "files", "x.ipynb"), "{}")
    const refused = (await handlers.plan_download!.run({ gcs: "gs://bucket/x.ipynb" }, call()).catch((error: unknown) => error)) as { refusal?: { code?: string } }
    expect(refused.refusal?.code).toBe("INPUT_INVALID")
    const overwritten = (await handlers.plan_download!.run({ gcs: "gs://bucket/x.ipynb", overwrite: true }, call())) as Record<string, unknown>
    expect((overwritten.output as { replaces: boolean }).replaces).toBe(true)
  })

  test("plan_download binds the source revision and the exact existing target bytes", async () => {
    const { fakes, handlers } = await table()
    mkdirSync(join(directory, ".colab", "files"), { recursive: true })
    const target = join(directory, ".colab", "files", "bound.ipynb")
    writeFileSync(target, "old bytes\n")
    fakes.drive.files.set("file-bound", {
      file: { id: "file-bound", name: "bound.ipynb", mimeType: "application/x-ipynb+json", headRevisionId: "rev-1", ownedByMe: true },
      bytes: new Uint8Array([1, 2, 3]),
    })
    const planned = (await handlers.plan_download!.run({ drive: "file-bound", overwrite: true }, call())) as Record<string, unknown>
    const preview = planned.output as { revision: string; replaces: boolean; sha256: string }
    expect(preview.revision).toBe("drive:file-bound:rev-1|")
    expect(preview.replaces).toBe(true)
    expect(preview.sha256).toMatch(/^sha256:[0-9a-f]{64}$/)
    // The existing destination changes after the preview: the commit refuses before touching anything.
    writeFileSync(target, "changed bytes\n")
    const changedTarget = (await handlers.download!.run({}, call(planOf({ plan: planned }))).catch((error: unknown) => error)) as { refusal?: { code?: string } }
    expect(changedTarget.refusal?.code).toBe("PLAN_INVALID")
    expect(readFileSync(target, "utf8")).toBe("changed bytes\n")
    // Restore the target, then move the Drive source revision: the same plan refuses.
    writeFileSync(target, "old bytes\n")
    fakes.drive.files.set("file-bound", {
      file: { id: "file-bound", name: "bound.ipynb", mimeType: "application/x-ipynb+json", headRevisionId: "rev-2", ownedByMe: true },
      bytes: new Uint8Array([1, 2, 3]),
    })
    const changedSource = (await handlers.download!.run({}, call(planOf({ plan: planned }))).catch((error: unknown) => error)) as { refusal?: { code?: string } }
    expect(changedSource.refusal?.code).toBe("PLAN_INVALID")
    expect(readFileSync(target, "utf8")).toBe("old bytes\n")
    // Same revision label, different bytes: the plan still refuses and leaves the target alone.
    fakes.drive.files.set("file-bound", {
      file: { id: "file-bound", name: "bound.ipynb", mimeType: "application/x-ipynb+json", headRevisionId: "rev-1", ownedByMe: true },
      bytes: new Uint8Array([9, 8, 7]),
    })
    const changedBytes = (await handlers.download!.run({}, call(planOf({ plan: planned }))).catch((error: unknown) => error)) as { refusal?: { code?: string } }
    expect(changedBytes.refusal?.code).toBe("PLAN_INVALID")
    expect(readFileSync(target, "utf8")).toBe("old bytes\n")
  })

  test("plan_download never writes a GCS object that was missing when previewed", async () => {
    const { fakes, handlers } = await table()
    const planned = (await handlers.plan_download!.run({ gcs: "gs://bucket/later.ipynb" }, call())) as Record<string, unknown>
    fakes.gcs.objects.set("gs://bucket/later.ipynb", new Uint8Array([1, 2, 3]))
    const refused = (await handlers.download!.run({}, call(planOf({ plan: planned }))).catch((error: unknown) => error)) as { refusal?: { code?: string } }
    expect(refused.refusal?.code).toBe("PLAN_INVALID")
    expect(existsSync(join(directory, ".colab", "files", "later.ipynb"))).toBe(false)
  })

  test("a realistic large directory upload fits the 64 KB plan budget and commits every file", async () => {
    const { fakes, harness, registration, privateKey } = await registered()
    try {
      const total = makeDataset("large-dataset", 360)
      const planned = (await harness.call("plan_upload", { sessionID: "s1", input: { account: "work", runtime: RUNTIME.id, path: "large-dataset" }, consumer: GRANT_CONSUMER })) as {
        planId: string
        method: string
        output: { files: unknown[]; moreFiles: number; bytes: number }
      }
      expect(planned.method).toBe("upload")
      expect(planned.planId).toBeTruthy()
      expect(planned.output).toMatchObject({ moreFiles: 340, bytes: total })
      expect(planned.output.files).toHaveLength(20)
      const committed = (await uploadWithGrant(harness, privateKey, planned.planId)) as { state?: string; bytes?: number }
      expect(committed.state).toBe("ok")
      expect(committed.bytes).toBe(total)
      const uploaded = fakes.runtime.contents.get(RUNTIME.id) ?? new Map<string, Uint8Array>()
      expect(uploaded.size).toBe(360)
      expect(uploaded.has("/content/large-dataset/sample-0359.csv")).toBe(true)
    } finally {
      await registration.dispose()
    }
  })

  test("a directory whose plan is over the 64 KB budget is refused", async () => {
    const { harness, registration } = await registered()
    try {
      makeDataset("over-limit-dataset", 750)
      const failure = await declaredFailureOf(
        harness.call("plan_upload", { sessionID: "s1", input: { account: "work", runtime: RUNTIME.id, path: "over-limit-dataset" }, consumer: GRANT_CONSUMER }),
      )
      expect(failure.data.code).toBe("PLAN_INVALID")
      expect(failure.message).toContain("65536-byte limit")
    } finally {
      await registration.dispose()
    }
  })

  test("a commit binds the upload bytes derived from the verified fingerprint", async () => {
    const { fakes, harness, registration, privateKey } = await registered()
    try {
      writeFileSync(join(directory, "guarded.csv"), "before\n")
      const planned = (await harness.call("plan_upload", { sessionID: "s1", input: { account: "work", runtime: RUNTIME.id, path: "guarded.csv" }, consumer: GRANT_CONSUMER })) as { planId: string }
      const probe = fakes.check.probe.bind(fakes.check)
      fakes.check.probe = async (target, input) => {
        writeFileSync(join(directory, "guarded.csv"), "after\n")
        return probe(target, input)
      }
      const failure = await declaredFailureOf(uploadWithGrant(harness, privateKey, planned.planId))
      expect(failure.data.code).toBe("PLAN_INVALID")
      expect(fakes.runtime.contents.get(RUNTIME.id)).toBeUndefined()
    } finally {
      await registration.dispose()
    }
  })

  test("plan_upload binds file or folder kind, and a same-content kind change is refused", async () => {
    const { handlers } = await table()
    const source = join(directory, "kind-source")
    writeFileSync(source, "same\n")
    try {
      const planned = (await handlers.plan_upload!.run({ runtime: RUNTIME.id, path: "kind-source" }, call())) as Record<string, unknown>
      rmSync(source)
      mkdirSync(source)
      writeFileSync(join(source, "kind-source"), "same\n")
      const refused = (await handlers.upload!.run({}, call(planOf({ plan: planned }))).catch((error: unknown) => error)) as { refusal?: { code?: string } }
      expect(refused.refusal?.code).toBe("PLAN_INVALID")
    } finally {
      rmSync(source, { recursive: true, force: true })
    }
  })

  test("cleanup releases only the runtime ids the preview showed, not one added later", async () => {
    const { deps, fakes, handlers } = await table()
    const second = { ...RUNTIME, id: "oc-direct-second" }
    await deps.ledger.putRuntime(second)
    const original = deps.ledger.listRuntimes.bind(deps.ledger)
    let lists = 0
    Object.assign(deps.ledger, {
      listRuntimes: async (filter: Parameters<typeof original>[0]) => {
        lists += 1
        if (lists === 3) await deps.ledger.putRuntime({ ...RUNTIME, id: "oc-direct-later" })
        return original(filter)
      },
    })
    const planned = (await handlers.plan_cleanup!.run({}, call())) as Record<string, unknown>
    const preview = planned.output as { release: string[] }
    expect(preview.release).toEqual(expect.arrayContaining([RUNTIME.id, second.id]))
    const committed = (await handlers.cleanup!.run({}, call(planOf({ plan: planned })))) as { released: string[] }
    expect(committed.released.sort()).toEqual([RUNTIME.id, second.id].sort())
    expect(fakes.release.released.map((entry) => entry.id).sort()).toEqual([RUNTIME.id, second.id].sort())
    expect(fakes.release.released.some((entry) => entry.id === "oc-direct-later")).toBe(false)
  })
})
