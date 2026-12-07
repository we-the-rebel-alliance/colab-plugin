/**
 * The seven direct change tools' previews bind the commit to what the person saw: `plan_run` to the exact cells and
 * their sha256, `plan_edit` to the notebook's hash, `plan_upload` to each file's content hash. A change between the
 * preview and the commit is refused (`PLAN_INVALID`), so a commit never runs code or sends a file the preview did not
 * show.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, test } from "vitest"
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import type { RuntimeRecord } from "../../src/provider/ports.js"
import { accountsFor } from "../../src/accounts.js"
import { notebookHash } from "../../src/provider/notebooks/model.js"
import { createHandlers } from "../../src/handlers/index.js"
import { manifest, version } from "../../src/manifest.js"
import { fakeDeps } from "../fakes/index.js"
import { silentAccountEvents } from "../support/account-events.js"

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
  const handlers = createHandlers({ deps, manifest, version, hostVersion: "2.4.1", profiles: accountsFor(manifest, options), problems: [], accountEvents: silentAccountEvents })
  return { deps, fakes, handlers }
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
})
