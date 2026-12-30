/**
 * The conformance recorder: drives the plugin's real handler table with the in-memory provider, then writes
 * `fixtures/conformance.json`. `plugin-kit record` replays and redacts the file; this test invents nothing about the
 * kit.
 */
import { createHash, createPrivateKey, createPublicKey } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, test } from "vitest"
import { resolveAccount } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { signGrant } from "@we-the-rebel-alliance/plugin-contract/grant"
import { redactValue } from "@we-the-rebel-alliance/plugin-contract/kit"
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import { accountsFor } from "../../src/accounts.js"
import { PLAN_ACTIONS, type PlanAction } from "../../src/domain/actions.js"
import { createHandlers } from "../../src/handlers/index.js"
import { manifest, pkg, version } from "../../src/manifest.js"
import { accountSignal } from "../../src/handlers/status.js"
import { fakeDeps, type Fakes } from "../fakes/index.js"
import { ScriptedGcs } from "../fakes/enterprise-gcs.js"
import { ScriptedVertex } from "../fakes/enterprise-vertex.js"
import { silentAccountEvents } from "../support/account-events.js"
import type { RunRecord, RuntimeRecord } from "../../src/provider/ports.js"

const ROOT = fileURLToPath(new URL("../../", import.meta.url))
const NOW = "2026-11-21T09:00:00.000Z"
/** Fixed verified owners for the two synthetic accounts so recorded fixtures match everywhere. */
const FIXTURE_OWNER = { id: "mailto:work@example.test", label: "work@example.test" }
const PERSONAL_OWNER = { id: "mailto:personal@example.test", label: "personal@example.test" }
const OTHER_OWNER = "other@example.test"

const runtime = (id: string, account: string): RuntimeRecord => ({
  id,
  account,
  backend: "colab",
  spec: { variant: "VARIANT_GPU", shape: "SHAPE_STANDARD", accelerator: "T4" },
  createdAt: "2026-11-21T08:00:00.000Z",
  nonce: "0123456789abcdef0123456789abcdef",
  keep: ["/content/outputs/**"],
  lease: { releaseAfterIdleMinutes: 20, maxHours: 4 },
  state: "ready",
  tier: "SUBSCRIPTION_TIER_FREE",
})

const run = (runId: string, account: string, runtimeId: string): RunRecord => ({
  runId,
  account,
  backend: "colab",
  state: "ok",
  runtime: runtimeId,
  spec: "T4 GPU",
  startedAt: "2026-11-21T08:10:00.000Z",
  endedAt: "2026-11-21T08:12:30.000Z",
  cellIds: ["cell-1", "cell-2"],
  outputPaths: [],
  notebook: "analysis.ipynb",
})

interface Emitted {
  readonly name: string
  readonly data: unknown
}

function call(account: string, emitted: Emitted[], plan?: unknown): MethodCall {
  return {
    sessionID: "ses_record",
    agent: "build",
    messageID: "msg_record",
    id: "call_record",
    signal: new AbortController().signal,
    progress: async () => undefined,
    account,
    bus: {
      emit: async (name: string, data: unknown) => {
        emitted.push({ name, data })
        return { ok: true as const }
      },
    },
    access: { rules: [] },
    unguardedAgents: async () => [],
    door: "rpc",
    ...(plan === undefined ? {} : { plan }),
  } as unknown as MethodCall
}

/** The keys contract §8 lets a preview answer carry into the fixture. */
const PREVIEW_KEYS = ["output", "reaches", "changes", "cost", "trust"] as const

/** A generated id or display-name token, replaced with the stable fixture value in every string. */
function stable(value: unknown): unknown {
  if (typeof value === "string") {
    return value
      // The ULIDs a run, a job or a runtime mints: a fixture names a stable one instead.
      .replace(/01m[0-9a-z]{23}/g, "01mrecord00000000000000000")
      .replace(/oc-job-[0-9a-z]{26}/g, "oc-job-record")
      .replace(/oc-[0-9a-z]{26}/g, "oc-record")
      .replace(/\[oc-[0-9a-z]{8}\]/g, "[oc-fixture]")
      .replace(/gs:\/\/results\/[0-9a-z]{8}\//g, "gs://results/fixture/")
  }
  if (Array.isArray(value)) return value.map((item) => stable(item))
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        key === "scheduleToken" && typeof item === "string"
          ? "fixture"
          : // A cell's elapsed milliseconds are wall-clock timing, not content: the fixture records zero.
            key === "ms" && typeof item === "number"
            ? 0
            : stable(item),
      ]),
    )
  }
  return value
}

/** One action's preview and commit, as the fixture records them. */
async function recordAction(
  handlers: ReturnType<typeof createHandlers>,
  id: string,
  action: PlanAction,
  params: unknown,
  account: string,
  emitted: Emitted[],
): Promise<{ id: string; preview: { answer: Record<string, unknown> }; commit: { answer: unknown } }> {
  const category = PLAN_ACTIONS[action].category
  const planned = (await (category === "delete" ? handlers.plan_delete : handlers.plan_write)!.run({ action, params }, call(account, emitted))) as Record<string, unknown>
  const committed = await (category === "delete" ? handlers.delete : handlers.write)!.run({ planId: "minted-by-the-fixture" }, call(account, emitted, planned))
  const answer = Object.fromEntries(PREVIEW_KEYS.filter((key) => planned[key] !== undefined).map((key) => [key, planned[key]]))
  return stable({ id, preview: { answer }, commit: { answer: committed } }) as {
    id: string
    preview: { answer: Record<string, unknown> }
    commit: { answer: unknown }
  }
}

/** A deterministic test key: its seed is a published label, never a credential. */
function grantKeys(): { privateKey: ReturnType<typeof createPrivateKey>; publicKey: string } {
  const seed = createHash("sha256").update("colab-plugin conformance grant fixture").digest()
  const prefix = Buffer.from("302e020100300506032b657004220420", "hex")
  const privateKey = createPrivateKey({ key: Buffer.concat([prefix, seed]), format: "der", type: "pkcs8" })
  return { privateKey, publicKey: createPublicKey(privateKey).export({ type: "spki", format: "pem" }).toString() }
}

/** One direct tool's preview and commit, as the fixture records them. */
async function recordDirect(
  handlers: ReturnType<typeof createHandlers>,
  tool: string,
  input: unknown,
  account: string,
  emitted: Emitted[],
): Promise<{ id: string; preview: { answer: Record<string, unknown> }; commit: { answer: unknown } }> {
  const planned = (await handlers[`plan_${tool}`]!.run(input as never, call(account, emitted))) as Record<string, unknown>
  const committed = await handlers[tool]!.run({ planId: "minted-by-the-fixture" }, call(account, emitted, planned))
  const answer = Object.fromEntries(PREVIEW_KEYS.filter((key) => planned[key] !== undefined).map((key) => [key, planned[key]]))
  return stable({ id: `colab.${tool}`, preview: { answer }, commit: { answer: committed } }) as {
    id: string
    preview: { answer: Record<string, unknown> }
    commit: { answer: unknown }
  }
}

/** Preview and commit every non-local action, over the in-memory provider. */
async function recordedActions(): Promise<unknown[]> {
  const { deps, fakes } = fakeDeps({ options: { access: "all", accounts: { work: { access: "write" } } } })
  fakes.colab.tier = "SUBSCRIPTION_TIER_FREE"
  const profiles = accountsFor(manifest, { accounts: { work: { access: "write" } } })
  const handlers = createHandlers({ deps, manifest, version, hostVersion: "2.6.7", profiles, problems: [], accountEvents: silentAccountEvents })
  const emitted: Emitted[] = []
  const actions = [await recordAction(handlers, "colab.write", "runtime.create", { spec: { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" } }, "work", emitted)]
  await deps.ledger.putRuntime(runtime("oc-record", "work"))
  actions.push(await recordAction(handlers, "colab.delete", "runtime.delete", { runtime: "oc-record" }, "work", emitted))
  return actions
}

/** The three Enterprise snapshots: jobs, schedules and specs, over the in-memory Enterprise provider. */
async function recordedEnterpriseSnapshots(): Promise<{ readonly jobs: unknown; readonly schedules: unknown; readonly specs: unknown }> {
  const options = { access: "all", accounts: { work: { backend: "enterprise", mode: "adc", access: "write", project: "proj", region: "us-central1" } } }
  const { deps, fakes } = fakeDeps({ options })
  fakes.clock.current = new Date(NOW)
  const vertex = new ScriptedVertex(fakes.clock)
  vertex.putJob({
    name: "projects/proj/locations/us-central1/notebookExecutionJobs/oc-record-job",
    displayName: "record job",
    state: "JOB_STATE_SUCCEEDED",
    createTime: "2026-11-21T08:00:00Z",
    updateTime: "2026-11-21T08:05:00Z",
    machineType: "e2-standard-4",
  })
  vertex.schedules.set("projects/proj/locations/us-central1/schedules/1", {
    name: "projects/proj/locations/us-central1/schedules/1",
    displayName: "record nightly",
    cron: "0 9 * * *",
    state: "ACTIVE",
    startedRunCount: 1,
    maxRunCount: 10,
    jobRequest: {
      parent: "projects/proj/locations/us-central1",
      notebookExecutionJob: { executionTimeout: "3600s", customEnvironmentSpec: { machineSpec: { machineType: "e2-standard-4" } } },
    },
  } as never)
  vertex.templates = [{ name: "projects/proj/locations/us-central1/notebookRuntimeTemplates/tpl-1", machineSpec: { machineType: "e2-standard-4" } }]
  const profiles = accountsFor(manifest, options)
  const handlers = createHandlers({ deps: { ...deps, vertex }, manifest, version, hostVersion: "2.6.7", profiles, problems: [], accountEvents: silentAccountEvents })
  const emitted: Emitted[] = []
  return {
    jobs: await handlers.jobs_read!.run({ source: "jobs" }, call("work", emitted)),
    schedules: await handlers.schedules_read!.run({ source: "schedules" }, call("work", emitted)),
    specs: await handlers.specs_read!.run({ source: "specs" }, call("work", emitted)),
  }
}

/**
 * The four direct actions whose effect is not `local`, so the fixture must record each (`run`, `upload`, `pause` and
 * `cleanup`). `edit`, `download` and `cancel` are local and are proven in the unit suites against the real handlers.
 */
async function recordedDirectActions(): Promise<unknown[]> {
  const directory = mkdtempSync(join(tmpdir(), "colab-record-direct-"))
  try {
    const options = {
      access: "all",
      accounts: { work: { access: "write" }, ent: { backend: "enterprise", mode: "adc", access: "write", project: "proj", region: "us-central1", outputBucket: "gs://results", serviceAccount: "runner@proj.iam.gserviceaccount.com" } },
    }
    const { deps, fakes } = fakeDeps({ options, directory })
    fakes.colab.tier = "SUBSCRIPTION_TIER_FREE"
    const vertex = new ScriptedVertex(fakes.clock)
    const enterprise = { ...deps, vertex, gcs: new ScriptedGcs() }
    writeFileSync(join(directory, "record.txt"), "a record\n")
    await enterprise.ledger.putRuntime({ ...runtime("oc-record", "work"), calibration: { hiddenPathsVisible: false, baselineConnections: {}, probeKernel: { id: "k", executionCount: 1, startMs: 1, rttMs: 1 }, snippetVersion: "fake", at: "2026-11-21T08:00:10.000Z" } })
    vertex.schedules.set("projects/proj/locations/us-central1/schedules/1", {
      name: "projects/proj/locations/us-central1/schedules/1",
      displayName: "record nightly",
      cron: "0 9 * * *",
      state: "ACTIVE",
      jobRequest: { parent: "projects/proj/locations/us-central1", notebookExecutionJob: { executionTimeout: "3600s" } },
    } as never)
    const profiles = accountsFor(manifest, options)
    const handlers = createHandlers({ deps: enterprise, manifest, version, hostVersion: "2.6.7", profiles, problems: [], accountEvents: silentAccountEvents })
    const emitted: Emitted[] = []
    return [
      await recordDirect(handlers, "cleanup", {}, "work", emitted),
      await recordDirect(handlers, "pause", { schedule: "1", account: "ent" }, "ent", emitted),
      await recordDirect(handlers, "run", { runtime: "oc-record", code: "print(1)" }, "work", emitted),
      await recordDirect(handlers, "upload", { runtime: "oc-record", path: "record.txt" }, "work", emitted),
    ]
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

/** The valid grant and the four refusals #40 names, over one declared action. */
function grantRecording(): Record<string, unknown> {
  const { privateKey, publicKey } = grantKeys()
  const now = 1_800_000_000
  const audience = pkg.name
  const act = "colab.write"
  const capability = "colab.write"
  const consumer = "consumer:colab"
  const manifestHash = `sha256:${"a".repeat(64)}`
  const input = { planId: "plan_fixture_1" }
  const request = { act, actions: { [act]: "required" }, audience, consumer, capability, account: "work", scope: {}, manifest: manifestHash, now }
  const base = { key: privateKey, kid: "host_2026_12", audience, consumer, capability, account: "work", scope: {}, act, manifest: manifestHash, iat: now - 5, exp: now + 55, cfm: true as const }
  const valid = signGrant({ ...base, input, jti: "colab_fixture_valid_1" })
  const caseOf = (name: string, token: string, store: readonly string[], expect: Record<string, unknown>) => ({
    name,
    token,
    input,
    request,
    store: { used: store },
    expect,
  })
  return {
    publicKey,
    cases: [
      caseOf("valid", valid, [], { ok: true }),
      {
        name: "valid-delete",
        token: signGrant({ ...base, act: "colab.delete", capability: "colab.delete", input, jti: "colab_fixture_valid_delete_1" }),
        input,
        request: { ...request, act: "colab.delete", capability: "colab.delete", actions: { "colab.delete": "required" } },
        store: { used: [] },
        expect: { ok: true },
      },
      caseOf("wrong-audience", signGrant({ ...base, audience: "@we-the-rebel-alliance/other-plugin", input, jti: "colab_fixture_wrong_aud_1" }), [], { ok: false, code: "GRANT_AUDIENCE_MISMATCH" }),
      caseOf("digest-mismatch", signGrant({ ...base, input: { planId: "plan_fixture_2" }, jti: "colab_fixture_digest_1" }), [], { ok: false, code: "GRANT_DIGEST_MISMATCH" }),
      caseOf("expired", signGrant({ ...base, input, iat: now - 100, exp: now - 40, jti: "colab_fixture_expired_1" }), [], { ok: false, code: "GRANT_EXPIRED" }),
      caseOf("replayed", valid, ["colab_fixture_valid_1"], { ok: false, code: "GRANT_REPLAYED" }),
    ],
  }
}

async function seed(fakes: Fakes): Promise<void> {
  const work = runtime("oc-work", "work")
  const personal = runtime("oc-personal", "personal")
  await fakes.ledger.putRuntime(work)
  await fakes.ledger.putRuntime(personal)
  await fakes.ledger.putRun(run("run-work-1", "work", work.id))
  await fakes.ledger.putRun(run("run-personal-1", "personal", personal.id))
  fakes.auth.grants.set("work", ["https://www.googleapis.com/auth/colaboratory"])
  fakes.auth.grants.set("personal", ["https://www.googleapis.com/auth/colaboratory.readonly"])
  fakes.auth.emails.set("work", "work@example.test")
  fakes.auth.emails.set("personal", "personal@example.test")
  fakes.colab.runtimes.set("oc-work", { name: `runtimes/${work.id}`, spec: work.spec })
  fakes.colab.runtimes.set("oc-personal", { name: `runtimes/${personal.id}`, spec: personal.spec })
}

const codeOf = async (work: () => Promise<unknown>): Promise<string> => {
  try {
    await work()
    return "ok"
  } catch (error) {
    return typeof error === "object" && error !== null && "refusal" in error ? ((error as { refusal: { code: string } }).refusal.code ?? "unknown") : "unknown"
  }
}

describe("conformance recording", () => {
  test("records two accounts, all six sources, status and the changed event", async () => {
    const rawOptions = { access: "all", accounts: { work: { access: "write" }, personal: { access: "write" } } }
    const { deps, fakes } = fakeDeps({ options: rawOptions })
    fakes.clock.current = new Date(NOW)
    await seed(fakes)
    const profiles = accountsFor(manifest, rawOptions)
    const handlers = createHandlers({ deps, manifest, version, hostVersion: "2.6.7", profiles, problems: [], accountEvents: silentAccountEvents })
    const emitted: Emitted[] = []

    const workPage = (await handlers.events_list!.run({ source: "runs" }, call("work", emitted))) as {
      cursor: string
      account: string
      source: string
      owner: { id: string; label: string }
      events: readonly { external_id: string }[]
    }
    const personalPage = (await handlers.events_list!.run({ source: "runs" }, call("personal", emitted))) as {
      cursor: string
      owner: { id: string; label: string }
      events: readonly { external_id: string }[]
    }
    fakes.auth.emails.set("work", OTHER_OWNER)
    const ownerSwapCode = await codeOf(async () =>
      handlers.events_list!.run({ source: "runs", cursor: workPage.cursor }, call("work", emitted)),
    )
    fakes.auth.emails.set("work", "work@example.test")
    const probeRuns = (await handlers.probe!.run({ source: "runs" }, call("work", emitted))) as Record<string, unknown>
    expect(workPage.owner).toEqual(FIXTURE_OWNER)
    expect(personalPage.owner).toEqual(PERSONAL_OWNER)
    expect((probeRuns.owner as { id: string }).id).toBe(FIXTURE_OWNER.id)
    const fixed = workPage as unknown as Record<string, unknown>
    const required = resolveAccount(profiles.map((profile) => ({ alias: profile.alias })), {})
    const unknown = resolveAccount(profiles.map((profile) => ({ alias: profile.alias })), { account: "nobodyhere" })
    const crossed = await codeOf(async () => handlers.events_list!.run({ source: "runs", cursor: workPage.cursor }, call("personal", emitted)))
    expect(ownerSwapCode).toBe("CURSOR_INVALID")
    const workEventIds = workPage.events.map((event) => event.external_id)
    const personalEventIds = personalPage.events.map((event) => event.external_id)
    const isolated =
      workEventIds.length > 0 &&
      personalEventIds.length > 0 &&
      workEventIds.every((id) => id === "run-work-1") &&
      personalEventIds.every((id) => id === "run-personal-1")
    expect(isolated).toBe(true)

    const probeRuntimes = (await handlers.probe!.run({ source: "runtimes" }, call("work", emitted))) as Record<string, unknown>
    const snapshot = await handlers.runtimes_read!.run({ source: "runtimes" }, call("work", emitted))
    const probeJobs = (await handlers.probe!.run({ source: "jobs" }, call("work", emitted))) as Record<string, unknown>
    const probeSchedules = (await handlers.probe!.run({ source: "schedules" }, call("work", emitted))) as Record<string, unknown>
    const probeSpecs = (await handlers.probe!.run({ source: "specs" }, call("work", emitted))) as Record<string, unknown>
    const probeUsage = (await handlers.probe!.run({ source: "usage" }, call("work", emitted))) as Record<string, unknown>
    const usageSnapshot = await handlers.usage_read!.run({ source: "usage" }, call("work", emitted))
    const enterpriseSnapshots = await recordedEnterpriseSnapshots()
    const status = (await handlers.status!.run({}, call("default", emitted))) as { accounts: readonly { alias: string; owner?: { id: string } }[] }
    expect((probeRuntimes.owner as { id: string }).id).toBe(FIXTURE_OWNER.id)
    expect(probeRuntimes.owner).toEqual(workPage.owner)
    expect(probeRuns.owner).toEqual(workPage.owner)
    expect(status.accounts.find((account) => account.alias === "work")?.owner).toEqual(workPage.owner)
    expect(status.accounts.find((account) => account.alias === "personal")?.owner).toEqual(personalPage.owner)

    // `cleanup` is a commit now, so the recorder drives its preview and then its commit.
    const cleanupPlan = (await handlers.plan_cleanup!.run({}, call("work", emitted))) as Record<string, unknown>
    const cleanup = (await handlers.cleanup!.run({}, call("work", emitted, cleanupPlan))) as { released: readonly string[] }
    expect(cleanup.released).toEqual(["oc-work"])
    expect(emitted.some((event) => event.name === "changed")).toBe(true)

    expect(required.ok).toBe(false)
    expect(unknown.ok).toBe(false)
    expect(crossed).toBe("CURSOR_INVALID")
    expect(workPage.source).toBe("runs")
    expect(workPage.account).toBe("work")

    const signals: Record<string, Awaited<ReturnType<typeof accountSignal>>> = {}
    for (const profile of profiles) signals[profile.alias] = await accountSignal(deps, profile)
    expect(signals.work?.state).toBe("ready")

    const actions = [...(await recordedActions()), ...(await recordedDirectActions())]
    const fixture = {
      $comment: "Recorded from the plugin's own handlers over the in-memory provider: two synthetic accounts, all six sources, a write that emits changed, the strict status, and every non-local action's preview and commit under a valid grant and the four refusals #40 names. No Google account, no real owner and no live provider are involved, so the live T1 account cases are not run; the aliases, required, unknown, cursor, isolation and ownerSwap cases are the recorded ones.",
      plugin: pkg.name,
      namespace: manifest.plugin.summary,
      accounts: {
        real: false,
        aliases: profiles.map((profile) => profile.alias),
        required: { method: "events_list", code: required.ok ? "ok" : required.code },
        unknown: { method: "events_list", account: "nobodyhere", code: unknown.ok ? "ok" : unknown.code },
        cursors: [{ method: "events_list", account: "work", other: "personal", code: crossed }],
        isolation: {
          method: "events_list",
          first: "work",
          second: "personal",
          isolated,
        },
        ownerSwap: {
          method: "events_list",
          account: "work",
          // Non-email placeholders stay distinct after `redactValue`, while the test above swaps real mailto owners.
          previousOwner: "mailto:owner-prev",
          nextOwner: "mailto:owner-next",
          code: ownerSwapCode,
        },
      },
      sources: {
        "colab.runs": {
          cases: [
            { input: { source: "runs" }, expect: "page", answer: fixed },
            { input: { source: "runs" }, expect: "page", answer: personalPage as unknown as Record<string, unknown> },
          ],
          probe: { answer: probeRuns },
        },
        "colab.runtimes": {
          snapshot: { answer: snapshot },
          probe: { answer: probeRuntimes },
        },
        "colab.jobs": {
          snapshot: { answer: enterpriseSnapshots.jobs },
          probe: { answer: probeJobs },
        },
        "colab.schedules": {
          snapshot: { answer: enterpriseSnapshots.schedules },
          probe: { answer: probeSchedules },
        },
        "colab.specs": {
          snapshot: { answer: enterpriseSnapshots.specs },
          probe: { answer: probeSpecs },
        },
        "colab.usage": {
          snapshot: { answer: usageSnapshot },
          probe: { answer: probeUsage },
        },
      },
      events: {
        emitted: [...new Set(emitted.map((event) => event.name))].sort(),
        status,
      },
      actions,
      grants: grantRecording(),
      rpc: {
        inputs: {
          edit: { path: "analysis.ipynb", ifHash: "sha256:0000000000000000000000000000000000000000000000000000000000000000", ops: [{ op: "clearOutputs" }] },
          run: { runtime: "oc-test", code: "print(1)" },
          cancel: { runId: "run-test" },
          upload: { runtime: "oc-test", path: "data.csv" },
          download: { runtime: "oc-test", path: "/content/data.csv" },
          pause: { schedule: "projects/p/locations/l/schedules/1" },
          cleanup: {},
          plan_write: { action: "runtime.create", params: { spec: { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" } } },
          plan_delete: { action: "runtime.delete", params: { runtime: "oc-test" } },
          plan_edit: { path: "analysis.ipynb", ops: [{ op: "create", cells: [] }] },
          plan_run: { runtime: "oc-test", code: "print(1)" },
          plan_cancel: { runId: "run-test" },
          plan_upload: { runtime: "oc-test", path: "data.csv" },
          plan_download: { runtime: "oc-test", path: "/content/data.csv" },
          plan_pause: { schedule: "projects/p/locations/l/schedules/1" },
          plan_cleanup: {},
        },
      },
    }
    // A plain `npm test` must not rewrite the committed fixture: it asserts the recorder still produces those bytes.
    // `npm run fixtures` regenerates it, then `plugin-kit record` replays and redacts the committed file.
    const grants = fixture.grants as { publicKey: string; cases: { token: string }[] }
    const redacted = redactValue(fixture, [], {
      publicKey: grants.publicKey,
      verifiedTokens: new Set(grants.cases.map((entry) => entry.token)),
    })
    const target = join(ROOT, "fixtures", "conformance.json")
    const generated = `${JSON.stringify(redacted, null, 2)}\n`
    if (process.env["UPDATE_FIXTURES"] === "1") {
      mkdirSync(join(ROOT, "fixtures"), { recursive: true })
      writeFileSync(target, generated)
    } else {
      expect(JSON.parse(readFileSync(target, "utf8")), "fixtures/conformance.json is stale; run npm run fixtures").toEqual(redacted)
    }
  })
})
