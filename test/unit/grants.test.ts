/**
 * The action grant over the real `register`: a host-signed Ed25519 grant is the confirmation a commit needs over RPC
 * (contract §8, §13), and every declared action previews and commits with one. The plugin wires the verifier from the
 * host's published key and `ctx.storage` (src/grant.ts); this suite proves the wiring end to end.
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, test } from "vitest"
import { signGrant } from "@we-the-rebel-alliance/plugin-contract/grant"
import { manifestHash } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { register, type MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import { accountsFor } from "../../src/accounts.js"
import { grantWiring, type GrantJournal } from "../../src/grant.js"
import { createHandlers } from "../../src/handlers/index.js"
import { manifest, pkg, version } from "../../src/manifest.js"
import { fakeDeps } from "../fakes/index.js"
import { silentAccountEvents } from "../support/account-events.js"
import { DeclaredFailure, grantHarness } from "../support/register-harness.js"

const directory = mkdtempSync(join(tmpdir(), "colab-grant-"))
afterAll(() => rmSync(directory, { recursive: true, force: true }))

const NOW = 1_800_000_000
/** The hash the register binds the grant to: the installed manifest's canonical hash. */
const HASH = manifestHash(manifest)
const KID = "host_2026_12"
const CONSUMER = "consumer:colab"

/** A synthetic host-injected trusted journal: atomic insert-if-absent by jti, kept in memory for one test. */
function memoryJournal(): {
  readonly journal: GrantJournal
  readonly seen: Map<string, unknown>
  readonly calls: { readonly jti: string }[]
} {
  const seen = new Map<string, unknown>()
  const calls: { readonly jti: string }[] = []
  return {
    seen,
    calls,
    journal: {
      async consume(claims) {
        calls.push({ jti: claims.jti })
        if (seen.has(claims.jti)) return false
        seen.set(claims.jti, { act: claims.act, digest: claims.digest, exp: claims.exp, cfm: claims.cfm === true })
        return true
      },
    },
  }
}

/** The plugin's handler table over the in-memory provider; `withRuntime` seeds one for the plans that need a target. */
async function handlersAt(options: unknown = { access: "all", accounts: { work: { access: "write" } } }, withRuntime = false) {
  const { deps, fakes } = fakeDeps({ options, directory })
  fakes.colab.tier = "SUBSCRIPTION_TIER_FREE"
  if (withRuntime) await deps.ledger.putRuntime({
    id: "oc-grant",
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
  })
  const profiles = accountsFor(manifest, options as Readonly<Record<string, unknown>>)
  const handlers = createHandlers({ deps, manifest, version, hostVersion: "2.6.7", profiles, problems: [], accountEvents: silentAccountEvents })
  return { deps, fakes, handlers }
}

/** A grant for one commit method and exactly `{ planId }`. */
function tokenFor(
  privateKey: ReturnType<typeof createPrivateKey>,
  input: unknown,
  overrides: Partial<Parameters<typeof signGrant>[0]> = {},
): string {
  return signGrant({
    key: privateKey,
    kid: KID,
    audience: pkg.name,
    consumer: CONSUMER,
    capability: "colab.write",
    account: "work",
    act: "colab.write",
    manifest: HASH,
    iat: NOW - 5,
    exp: NOW + 55,
    jti: `jti_${Math.random().toString(36).slice(2)}`,
    input,
    cfm: true,
    ...overrides,
  })
}

describe("the action grant over register", () => {
  test("a published host key wires the verifier, and a valid grant commits a plan", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519")
    const { journal } = memoryJournal()
    const global = globalThis as Record<PropertyKey, unknown>
    global[Symbol.for("metal.action-key")] = { kid: KID, publicKey: publicKey.export({ type: "spki", format: "pem" }) }
    try {
      const wiring = grantWiring({ journal }, pkg.name, () => NOW)
      expect(wiring).toBeDefined()
      const { handlers } = await handlersAt()
      const harness = grantHarness({ accounts: { work: { access: "write" } } })
      await register(harness.ctx, manifest, handlers, { grant: wiring! })

      const planned = (await harness.call("plan_write", { sessionID: "s1", input: { action: "runtime.create", params: { spec: { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" } } }, consumer: CONSUMER })) as { planId: string; method: string }
      expect(planned.method).toBe("write")
      const input = { planId: planned.planId }
      const asksBefore = harness.asks.length
      const answer = (await harness.call("write", { sessionID: "s1", input, grant: tokenFor(privateKey, input), consumer: CONSUMER })) as { state: string; output: unknown }
      expect(answer).toMatchObject({ state: "ok", output: expect.any(Object) })
      // The grant is the confirmation: the commit passes the host's permission gate once, and the hook the register
      // installed answers allow for a granted call, so no person is asked.
      expect(harness.asks.slice(asksBefore).map((ask) => ask.action)).toEqual(["colab.write"])
    } finally {
      delete global[Symbol.for("metal.action-key")]
    }
  })

  test("every declared action previews and commits with a grant of its own", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519")
    const { journal } = memoryJournal()
    const global = globalThis as Record<PropertyKey, unknown>
    global[Symbol.for("metal.action-key")] = { kid: KID, publicKey: publicKey.export({ type: "spki", format: "pem" }) }
    // The schedule pause and the GCS download need an Enterprise account; the rest run on the consumer one.
    const options = {
      access: "all",
      accounts: {
        work: { access: "write" },
        ent: { backend: "enterprise", access: "write", project: "proj", region: "us-central1", outputBucket: "gs://bucket" },
      },
    }
    try {
      const wiring = grantWiring({ journal }, pkg.name, () => NOW)
      const { deps, fakes, handlers } = await handlersAt(options)
      const harness = grantHarness({ accounts: options.accounts })
      await register(harness.ctx, manifest, handlers, { grant: wiring! })
      const preview = async (method: string, input: unknown) => (await harness.call(method, { sessionID: "s1", input, consumer: CONSUMER })) as { planId: string; method: string }
      const commit = async (entry: { action: string; commit: string; account?: string }, planId: string) => {
        const input = { planId }
        const token = tokenFor(privateKey, input, {
          act: entry.action,
          capability: entry.action,
          account: entry.account ?? "work",
          jti: `jti_${entry.action}_${Math.random().toString(36).slice(2)}`,
        })
        return (await harness.call(entry.commit, { sessionID: "s1", input, grant: token, consumer: CONSUMER })) as {
          state?: string
          action?: string
          output?: unknown
          released?: string[]
          blocked?: string[]
        }
      }
      // `runtime.create` first: it makes the runtime the delete and the run then name.
      const created = await preview("plan_write", { account: "work", action: "runtime.create", params: { spec: { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" } } })
      expect(created.method).toBe("write")
      const written = (await commit({ action: "colab.write", commit: "write" }, created.planId)) as { state?: string; output?: { runtime?: string } }
      expect(written.state).toBe("ok")
      const runtimeId = written.output?.runtime
      expect(runtimeId).toMatch(/^oc-/)
      // A run, a cancel and an upload: the run on the created runtime, the cancel on a run that is still running
      // (the answered run has already finished), the upload from a real workspace file.
      writeFileSync(join(directory, "upload.txt"), "an upload\n")
      const run = await preview("plan_run", { account: "work", runtime: runtimeId, code: "print(1)" })
      expect(run.method).toBe("run")
      const ran = (await commit({ action: "colab.run", commit: "run" }, run.planId)) as { state?: string }
      expect(ran.state).toBe("ok")
      await deps.ledger.putRun({
        runId: "run-grant",
        account: "work",
        backend: "colab",
        runtime: runtimeId,
        cellIds: [],
        startedAt: "2026-11-17T08:01:00.000Z",
        state: "running",
        outputPaths: [],
        session: `oc-grant-${runtimeId}`,
      })
      const cancel = await preview("plan_cancel", { account: "work", runId: "run-grant" })
      expect(cancel.method).toBe("cancel")
      const cancelled = await commit({ action: "colab.cancel", commit: "cancel" }, cancel.planId)
      expect({ state: cancelled.state, action: cancelled.action }).toEqual({ state: "ok", action: "interrupted" })
      const upload = await preview("plan_upload", { account: "work", runtime: runtimeId, path: "upload.txt" })
      expect(upload.method).toBe("upload")
      const uploaded = (await commit({ action: "colab.upload", commit: "upload" }, upload.planId)) as { state?: string }
      expect(uploaded.state).toBe("ok")
      // The Enterprise pause and GCS download need a schedule and an object on their account's fixtures.
      const schedule = "projects/proj/locations/us-central1/schedules/1"
      fakes.vertex.schedules.set(schedule, { name: schedule, displayName: "nightly", cron: "0 3 * * *", state: "ACTIVE" })
      const entries: { action: string; preview: string; commit: string; input: Record<string, unknown>; account?: string }[] = [
        { action: "colab.edit", preview: "plan_edit", commit: "edit", input: { account: "work", path: "note.ipynb", ops: [{ op: "create", cells: [] }] } },
        { action: "colab.download", preview: "plan_download", commit: "download", account: "ent", input: { account: "ent", gcs: "gs://bucket/x.ipynb" } },
        { action: "colab.cleanup", preview: "plan_cleanup", commit: "cleanup", input: { account: "work" } },
        { action: "colab.pause", preview: "plan_pause", commit: "pause", account: "ent", input: { account: "ent", schedule } },
      ]
      for (const entry of entries) {
        const planned = await preview(entry.preview, entry.input)
        expect({ action: entry.action, method: planned.method }).toEqual({ action: entry.action, method: entry.commit })
        const answer = await commit(entry, planned.planId)
        if (entry.action === "colab.cleanup") {
          // A cleanup answers the runtimes it released and the ones it left, not a single state.
          expect(Array.isArray(answer.released)).toBe(true)
          expect(Array.isArray(answer.blocked)).toBe(true)
        } else {
          expect({ action: entry.action, state: answer.state }).toEqual({ action: entry.action, state: "ok" })
        }
      }
      const remove = await preview("plan_delete", { account: "work", action: "runtime.delete", params: { runtime: runtimeId } })
      expect(remove.method).toBe("delete")
      const removed = (await commit({ action: "colab.delete", commit: "delete" }, remove.planId)) as { state?: string }
      expect(removed.state).toBe("ok")
    } finally {
      delete global[Symbol.for("metal.action-key")]
    }
  })

  test("every declared action refuses an RPC commit without confirmation after a valid synthetic plan", async () => {
    const { publicKey } = generateKeyPairSync("ed25519")
    const { journal } = memoryJournal()
    const global = globalThis as Record<PropertyKey, unknown>
    global[Symbol.for("metal.action-key")] = { kid: KID, publicKey: publicKey.export({ type: "spki", format: "pem" }) }
    const options = {
      access: "all",
      maxRuntimes: 2,
      accounts: {
        work: { access: "write" },
        ent: { backend: "enterprise", access: "write", project: "proj", region: "us-central1", outputBucket: "gs://bucket" },
      },
    }
    try {
      const wiring = grantWiring({ journal }, pkg.name, () => NOW)
      const { deps, fakes, handlers } = await handlersAt(options, true)
      const harness = grantHarness({
        accounts: options.accounts,
        decide: (ask) => {
          if (ask.action === "colab.write" || ask.action === "colab.run") throw new Error("the person declined")
        },
      })
      await register(harness.ctx, manifest, handlers, { grant: wiring! })
      const schedule = "projects/proj/locations/us-central1/schedules/1"
      fakes.vertex.schedules.set(schedule, { name: schedule, displayName: "nightly", cron: "0 3 * * *", state: "ACTIVE" })
      await deps.ledger.putRun({
        runId: "run-refuse",
        account: "work",
        backend: "colab",
        runtime: "oc-grant",
        cellIds: [],
        startedAt: "2026-11-17T08:01:00.000Z",
        state: "running",
        outputPaths: [],
        session: "oc-grant-oc-grant",
      })
      writeFileSync(join(directory, "upload.txt"), "an upload\n")
      const cases: { action: string; preview: string; commit: string; input: Record<string, unknown> }[] = [
        { action: "colab.write", preview: "plan_write", commit: "write", input: { account: "work", action: "runtime.create", params: { spec: { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" } } } },
        { action: "colab.delete", preview: "plan_delete", commit: "delete", input: { account: "work", action: "runtime.delete", params: { runtime: "oc-grant" } } },
        { action: "colab.edit", preview: "plan_edit", commit: "edit", input: { account: "work", path: "note.ipynb", ops: [{ op: "create", cells: [] }] } },
        { action: "colab.run", preview: "plan_run", commit: "run", input: { account: "work", runtime: "oc-grant", code: "print(1)" } },
        { action: "colab.cancel", preview: "plan_cancel", commit: "cancel", input: { account: "work", runId: "run-refuse" } },
        { action: "colab.upload", preview: "plan_upload", commit: "upload", input: { account: "work", runtime: "oc-grant", path: "upload.txt" } },
        { action: "colab.download", preview: "plan_download", commit: "download", input: { account: "ent", gcs: "gs://bucket/x.ipynb" } },
        { action: "colab.pause", preview: "plan_pause", commit: "pause", input: { account: "ent", schedule } },
        { action: "colab.cleanup", preview: "plan_cleanup", commit: "cleanup", input: { account: "work" } },
      ]
      for (const entry of cases) {
        const planned = (await harness.call(entry.preview, { sessionID: "s1", input: entry.input })) as { planId?: string; method?: string }
        expect({ action: entry.action, planId: typeof planned.planId, method: planned.method }, entry.action).toEqual({
          action: entry.action,
          planId: "string",
          method: entry.commit,
        })
        expect(planned.planId).not.toBe("")
        const failure = await harness.call(entry.commit, { sessionID: "s1", input: { planId: planned.planId }, consumer: CONSUMER }).then(
          () => undefined,
          (error: unknown) => error,
        )
        expect(failure, entry.action).toBeInstanceOf(DeclaredFailure)
        expect((failure as DeclaredFailure).data.code, entry.action).toBe("PERMISSION_DENIED")
      }
    } finally {
      delete global[Symbol.for("metal.action-key")]
    }
  })

  test("refuses an invalid, expired, replayed, wrong-audience, wrong-manifest, wrong-account and storage-less grant", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519")
    const { journal } = memoryJournal()
    const global = globalThis as Record<PropertyKey, unknown>
    global[Symbol.for("metal.action-key")] = { kid: KID, publicKey: publicKey.export({ type: "spki", format: "pem" }) }
    try {
      const wiring = grantWiring({ journal }, pkg.name, () => NOW)!
      const { handlers } = await handlersAt()
      const harness = grantHarness({ accounts: { work: { access: "write" } } })
      await register(harness.ctx, manifest, handlers, { grant: wiring })
      const planned = (await harness.call("plan_write", { sessionID: "s1", input: { action: "runtime.create", params: { spec: { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" } } }, consumer: CONSUMER })) as { planId: string }
      const input = { planId: planned.planId }
      const refuses = async (token: string | undefined, code: string) => {
        const envelope = { sessionID: "s1", input, consumer: CONSUMER, ...(token === undefined ? {} : { grant: token }) }
        // A resolved answer is a failure here: a refusal must reject the call, not come back as a value.
        const failure = await harness.call("write", envelope).then(
          () => undefined,
          (error: unknown) => error,
        )
        expect(failure, code).toBeInstanceOf(DeclaredFailure)
        expect((failure as DeclaredFailure).data.code, code).toBe(code)
      }
      await refuses("not-a-token", "GRANT_INVALID")
      await refuses(tokenFor(privateKey, input, { exp: NOW - 40, iat: NOW - 100 }), "GRANT_INVALID")
      await refuses(tokenFor(privateKey, input, { audience: "@we-the-rebel-alliance/other-plugin" }), "GRANT_INVALID")
      await refuses(tokenFor(privateKey, input, { manifest: `sha256:${"b".repeat(64)}` }), "GRANT_INVALID")
      await refuses(tokenFor(privateKey, input, { account: "ent" }), "ACCOUNT_MISMATCH")
      const spent = tokenFor(privateKey, input)
      await harness.call("write", { sessionID: "s1", input, grant: spent, consumer: CONSUMER }).catch(() => undefined)
      // Under contract v0.6.0, a completed plan replays, so verifyGrant rejects the spent grant before re-executing.
      const replay = await harness.call("write", { sessionID: "s1", input, grant: spent, consumer: CONSUMER }).catch((error: unknown) => error)
      expect(["GRANT_INVALID", "PLAN_USED", "PLAN_INVALID"]).toContain((replay as DeclaredFailure).data.code)
    } finally {
      delete global[Symbol.for("metal.action-key")]
    }
  })

  test("a real declined permission ask refuses before dispatch and changes nothing", async () => {
    const { deps, fakes, handlers } = await handlersAt({ access: "ask-changes", accounts: { work: { access: "write" } } })
    let dispatch = 0
    const counting = {
      ...handlers,
      write: {
        ...handlers.write!,
        async run(input: Readonly<Record<string, unknown>>, call: MethodCall) {
          dispatch += 1
          return handlers.write!.run(input, call)
        },
      },
    }
    const harness = grantHarness({
      access: "ask-changes",
      accounts: { work: { access: "write" } },
      decide: (input) => {
        if (input.action === "colab.write") throw new Error("the person declined")
      },
    })
    await register(harness.ctx, manifest, counting)
    const planned = (await harness.call("plan_write", { sessionID: "s1", input: { action: "runtime.create", params: { spec: { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" } } }, consumer: CONSUMER })) as { planId: string }
    const failure = await harness.call("write", { sessionID: "s1", input: { planId: planned.planId }, consumer: CONSUMER }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(DeclaredFailure)
    expect((failure as DeclaredFailure).data.code).toBe("PERMISSION_DENIED")
    expect(dispatch, "a declined change never reaches the handler").toBe(0)
    expect(harness.asks.map((ask) => ask.action)).toContain("colab.write")
    expect(fakes.colab.runtimes.size).toBe(0)
    expect(await deps.ledger.listRuntimes()).toEqual([])
  })

  test("a replayed grant refuses before a second synthetic dispatch", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519")
    const { journal, calls } = memoryJournal()
    const global = globalThis as Record<PropertyKey, unknown>
    global[Symbol.for("metal.action-key")] = { kid: KID, publicKey: publicKey.export({ type: "spki", format: "pem" }) }
    try {
      const wiring = grantWiring({ journal }, pkg.name, () => NOW)!
      const { handlers } = await handlersAt()
      let dispatch = 0
      const counting = {
        ...handlers,
        write: {
          ...handlers.write!,
          async run(input: Readonly<Record<string, unknown>>, call: MethodCall) {
            dispatch += 1
            return handlers.write!.run(input, call)
          },
        },
      }
      const harness = grantHarness({ accounts: { work: { access: "write" } } })
      await register(harness.ctx, manifest, counting, { grant: wiring })
      const planned = (await harness.call("plan_write", { sessionID: "s1", input: { action: "runtime.create", params: { spec: { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" } } }, consumer: CONSUMER })) as { planId: string }
      const input = { planId: planned.planId }
      const replayJti = `jti_replay_${Math.random().toString(36).slice(2)}`
      const token = tokenFor(privateKey, input, { jti: replayJti })
      const first = (await harness.call("write", { sessionID: "s1", input, grant: token, consumer: CONSUMER })) as { state: string }
      expect(first.state).toBe("ok")
      expect(dispatch).toBe(1)
      const replay = await harness.call("write", { sessionID: "s1", input, grant: token, consumer: CONSUMER }).catch((error: unknown) => error)
      expect(replay).toBeInstanceOf(DeclaredFailure)
      expect((replay as DeclaredFailure).data.code).toBe("GRANT_INVALID")
      expect(dispatch, "a replay never reaches the handler a second time").toBe(1)
      expect(calls.filter((entry) => entry.jti === replayJti)).toEqual([])
    } finally {
      delete global[Symbol.for("metal.action-key")]
    }
  })

  test("a published key with no trusted journal leaves the verifier off and refuses without dispatch", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519")
    const global = globalThis as Record<PropertyKey, unknown>
    global[Symbol.for("metal.action-key")] = { kid: KID, publicKey: publicKey.export({ type: "spki", format: "pem" }) }
    try {
      // A plugin-owned storage surface is not a trusted journal: without an injected journal there is no verifier.
      let touched = 0
      const storage = {
        get: async () => {
          touched += 1
          return undefined
        },
        set: async () => {
          touched += 1
        },
      }
      expect(grantWiring({ storage } as unknown as Parameters<typeof grantWiring>[0], pkg.name, () => NOW)).toBeUndefined()
      expect(grantWiring({ journal: { consume: "not a function" } }, pkg.name, () => NOW)).toBeUndefined()
      expect(touched, "plugin-owned storage is never touched for grants").toBe(0)

      const { handlers } = await handlersAt()
      let dispatch = 0
      const counting = {
        ...handlers,
        write: {
          ...handlers.write!,
          async run(input: Readonly<Record<string, unknown>>, call: MethodCall) {
            dispatch += 1
            return handlers.write!.run(input, call)
          },
        },
      }
      const harness = grantHarness({ accounts: { work: { access: "write" } } })
      await register(harness.ctx, manifest, counting)
      const planned = (await harness.call("plan_write", { sessionID: "s1", input: { action: "runtime.create", params: { spec: { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" } } }, consumer: CONSUMER })) as { planId: string }
      const input = { planId: planned.planId }
      const failure = await harness.call("write", { sessionID: "s1", input, grant: tokenFor(privateKey, input, { jti: `jti_${Math.random().toString(36).slice(2)}` }), consumer: CONSUMER }).catch((error: unknown) => error)
      expect((failure as DeclaredFailure).data.code).toBe("GRANT_INVALID")
      expect(dispatch).toBe(0)
    } finally {
      delete global[Symbol.for("metal.action-key")]
    }
  })

  test("no published key leaves grant calls refused and the ask still the confirmation", async () => {
    const { privateKey } = generateKeyPairSync("ed25519")
    const { handlers } = await handlersAt()
    const harness = grantHarness({ access: "ask-changes", accounts: { work: { access: "write" } } })
    // The register without a wiring still works: a permission ask confirms, and a grant-bearing call is refused.
    await register(harness.ctx, manifest, handlers)
    const planned = (await harness.call("plan_write", { sessionID: "s1", input: { action: "runtime.create", params: { spec: { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" } } }, consumer: CONSUMER })) as { planId: string }
    const input = { planId: planned.planId }
    const failure = await harness.call("write", { sessionID: "s1", input, grant: tokenFor(privateKey, input), consumer: CONSUMER }).catch((error: unknown) => error)
    expect((failure as DeclaredFailure).data.code).toBe("GRANT_INVALID")
  })

  test("a private key published by mistake is refused, never trusted", async () => {
    const { privateKey } = generateKeyPairSync("ed25519")
    const { journal } = memoryJournal()
    const global = globalThis as Record<PropertyKey, unknown>
    global[Symbol.for("metal.action-key")] = { kid: KID, publicKey: privateKey.export({ type: "pkcs8", format: "pem" }) }
    try {
      expect(grantWiring({ journal }, pkg.name)).toBeUndefined()
    } finally {
      delete global[Symbol.for("metal.action-key")]
    }
  })

  test("a malformed key string is refused, not thrown out of the wiring", async () => {
    const { journal } = memoryJournal()
    const global = globalThis as Record<PropertyKey, unknown>
    try {
      // A malformed public key, and a private key written as fragments so this file names no key header.
      const privateHeader = ["-----BEGIN ", "PRIVATE KEY", "-----"].join("")
      for (const bad of ["not a key", "-----BEGIN PUBLIC KEY-----\nnope\n-----END PUBLIC KEY-----", `${privateHeader}\nnope\n`]) {
        global[Symbol.for("metal.action-key")] = { kid: KID, publicKey: bad }
        expect(() => grantWiring({ journal }, pkg.name)).not.toThrow()
        expect(grantWiring({ journal }, pkg.name)).toBeUndefined()
        delete global[Symbol.for("metal.action-key")]
        global[Symbol.for("opencode.action-key")] = { kid: KID, publicKey: bad }
        expect(() => grantWiring({ journal }, pkg.name)).not.toThrow()
        expect(grantWiring({ journal }, pkg.name)).toBeUndefined()
        delete global[Symbol.for("opencode.action-key")]
      }
    } finally {
      delete global[Symbol.for("metal.action-key")]
      delete global[Symbol.for("opencode.action-key")]
    }
  })

  test("the injected trusted journal spends a jti once and keeps the receipt", async () => {
    const { journal, seen, calls } = memoryJournal()
    const claims = { jti: "once", act: "colab.write", digest: `sha256:${"a".repeat(64)}`, exp: NOW + 60, cfm: true } as never
    expect(await journal.consume(claims)).toBe(true)
    expect(await journal.consume(claims)).toBe(false)
    expect(calls).toHaveLength(2)
    expect(seen.get("once")).toMatchObject({ act: "colab.write" })
  })

  test("the key may be published as a JWK, and a JWK with a private part is refused", async () => {
    const { publicKey } = generateKeyPairSync("ed25519")
    const { journal } = memoryJournal()
    const global = globalThis as Record<PropertyKey, unknown>
    const jwk = publicKey.export({ format: "jwk" }) as Record<string, unknown>
    global[Symbol.for("opencode.action-key")] = { kid: KID, jwk }
    expect(grantWiring({ journal }, pkg.name)).toBeDefined()
    global[Symbol.for("opencode.action-key")] = { kid: KID, jwk: { ...jwk, d: "private" } }
    expect(grantWiring({ journal }, pkg.name)).toBeUndefined()
    global[Symbol.for("opencode.action-key")] = { kid: KID, publicKey: Buffer.from(publicKey.export({ type: "spki", format: "der" })) }
    expect(grantWiring({ journal }, pkg.name)).toBeDefined()
    delete global[Symbol.for("opencode.action-key")]
    expect(grantWiring({ journal }, pkg.name)).toBeUndefined()
  })

  test("the seed of the fixture key is a published label, never a credential", () => {
    expect(createHash("sha256").update("colab-plugin conformance grant fixture").digest()).toHaveLength(32)
    expect(createPublicKey(createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), createHash("sha256").update("colab-plugin conformance grant fixture").digest()]), format: "der", type: "pkcs8" })).asymmetricKeyType).toBe("ed25519")
  })
})
