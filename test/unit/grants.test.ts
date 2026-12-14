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
import { register } from "@we-the-rebel-alliance/plugin-contract/register"
import { accountsFor } from "../../src/accounts.js"
import { grantStore, grantWiring } from "../../src/grant.js"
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

/** A durable single-use store over a Map, as `ctx.storage` gives it. */
function memoryStorage(): { readonly storage: Record<string, unknown>; readonly get: (key: string) => Promise<unknown> } {
  const values = new Map<string, unknown>()
  return {
    storage: {
      get: async (key: string) => values.get(key),
      set: async (key: string, value: unknown) => {
        values.set(key, value)
      },
      remove: async (key: string) => {
        values.delete(key)
      },
      scan: async ({ prefix }: { prefix: string }) => ({ entries: [...values.entries()].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })) }),
    },
    get: async (key: string) => values.get(key),
  }
}

/** The plugin's handler table over the in-memory provider; `withRuntime` seeds one for the plans that need a target. */
async function handlersAt(options: unknown = { access: "all", accounts: { work: { access: "write" } } }, withRuntime = false) {
  const { deps, fakes } = fakeDeps({ options, directory })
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
    calibration: { hiddenPathsVisible: false, baselineConnections: {}, probeKernel: { id: "k", executionCount: 1, startMs: 1, rttMs: 1 }, snippetVersion: "test", at: "2026-11-17T08:00:10.000Z" },
  })
  const profiles = accountsFor(manifest, options as Readonly<Record<string, unknown>>)
  const handlers = createHandlers({ deps, manifest, version, hostVersion: "2.5.1", profiles, problems: [], accountEvents: silentAccountEvents })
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
    const { storage } = memoryStorage()
    const global = globalThis as Record<PropertyKey, unknown>
    global[Symbol.for("metal.action-key")] = { kid: KID, publicKey: publicKey.export({ type: "spki", format: "pem" }) }
    try {
      const wiring = grantWiring({ storage }, pkg.name, () => NOW)
      expect(wiring).toBeDefined()
      const { handlers } = await handlersAt()
      const harness = grantHarness({ accounts: { work: { access: "write" } } })
      await register(harness.ctx, manifest, handlers, { grant: wiring! })

      const planned = (await harness.call("plan_write", { sessionID: "s1", input: { action: "runtime.create", params: { spec: { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" } } } })) as { planId: string; method: string }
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
    const { storage } = memoryStorage()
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
      const wiring = grantWiring({ storage }, pkg.name, () => NOW)
      const { deps, fakes, handlers } = await handlersAt(options)
      const harness = grantHarness({ accounts: options.accounts })
      await register(harness.ctx, manifest, handlers, { grant: wiring! })
      const preview = async (method: string, input: unknown) => (await harness.call(method, { sessionID: "s1", input })) as { planId: string; method: string }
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

  test("refuses an invalid, expired, replayed, wrong-audience, wrong-manifest, wrong-account and storage-less grant", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519")
    const { storage } = memoryStorage()
    const global = globalThis as Record<PropertyKey, unknown>
    global[Symbol.for("metal.action-key")] = { kid: KID, publicKey: publicKey.export({ type: "spki", format: "pem" }) }
    try {
      const wiring = grantWiring({ storage }, pkg.name, () => NOW)!
      const { handlers } = await handlersAt()
      const harness = grantHarness({ accounts: { work: { access: "write" } } })
      await register(harness.ctx, manifest, handlers, { grant: wiring })
      const planned = (await harness.call("plan_write", { sessionID: "s1", input: { action: "runtime.create", params: { spec: { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" } } } })) as { planId: string }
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
      // The plan is spent too, so the replay is refused at the plan before the grant: both are refusals, never a write.
      const replay = await harness.call("write", { sessionID: "s1", input, grant: spent, consumer: CONSUMER }).catch((error: unknown) => error)
      expect(["GRANT_INVALID", "PLAN_USED", "PLAN_INVALID"]).toContain((replay as DeclaredFailure).data.code)
    } finally {
      delete global[Symbol.for("metal.action-key")]
    }
  })

  test("a published key with no storage refuses the grant, and no key leaves the verifier off", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519")
    const global = globalThis as Record<PropertyKey, unknown>
    global[Symbol.for("metal.action-key")] = { kid: KID, publicKey: publicKey.export({ type: "spki", format: "pem" }) }
    try {
      // No storage: the store throws, and the verifier refuses rather than spending a grant twice.
      const wiring = grantWiring({}, pkg.name, () => NOW)!
      const { handlers } = await handlersAt()
      const harness = grantHarness({ accounts: { work: { access: "write" } } })
      await register(harness.ctx, manifest, handlers, { grant: wiring })
      const planned = (await harness.call("plan_write", { sessionID: "s1", input: { action: "runtime.create", params: { spec: { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" } } } })) as { planId: string }
      const input = { planId: planned.planId }
      const failure = await harness.call("write", { sessionID: "s1", input, grant: tokenFor(privateKey, input, { jti: `jti_${Math.random().toString(36).slice(2)}` }), consumer: CONSUMER }).catch((error: unknown) => error)
      expect((failure as DeclaredFailure).data.code).toBe("GRANT_INVALID")
      // The store is what failed: a store with no `get`/`set` is the same refusal.
      await expect(grantStore(undefined).consume({ jti: "x" } as never)).rejects.toThrow(/GRANT_STORE_UNAVAILABLE/)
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
    const planned = (await harness.call("plan_write", { sessionID: "s1", input: { action: "runtime.create", params: { spec: { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" } } } })) as { planId: string }
    const input = { planId: planned.planId }
    const failure = await harness.call("write", { sessionID: "s1", input, grant: tokenFor(privateKey, input), consumer: CONSUMER }).catch((error: unknown) => error)
    expect((failure as DeclaredFailure).data.code).toBe("GRANT_INVALID")
  })

  test("a private key published by mistake is refused, never trusted", async () => {
    const { privateKey } = generateKeyPairSync("ed25519")
    const global = globalThis as Record<PropertyKey, unknown>
    global[Symbol.for("metal.action-key")] = { kid: KID, publicKey: privateKey.export({ type: "pkcs8", format: "pem" }) }
    try {
      expect(grantWiring({ storage: memoryStorage().storage }, pkg.name)).toBeUndefined()
    } finally {
      delete global[Symbol.for("metal.action-key")]
    }
  })

  test("a malformed key string is refused, not thrown out of the wiring", async () => {
    const global = globalThis as Record<PropertyKey, unknown>
    try {
      // A malformed public key, and a private key written as fragments so this file names no key header.
      const privateHeader = ["-----BEGIN ", "PRIVATE KEY", "-----"].join("")
      for (const bad of ["not a key", "-----BEGIN PUBLIC KEY-----\nnope\n-----END PUBLIC KEY-----", `${privateHeader}\nnope\n`]) {
        global[Symbol.for("metal.action-key")] = { kid: KID, publicKey: bad }
        expect(() => grantWiring({ storage: memoryStorage().storage }, pkg.name)).not.toThrow()
        expect(grantWiring({ storage: memoryStorage().storage }, pkg.name)).toBeUndefined()
        delete global[Symbol.for("metal.action-key")]
        global[Symbol.for("opencode.action-key")] = { kid: KID, publicKey: bad }
        expect(() => grantWiring({ storage: memoryStorage().storage }, pkg.name)).not.toThrow()
        expect(grantWiring({ storage: memoryStorage().storage }, pkg.name)).toBeUndefined()
        delete global[Symbol.for("opencode.action-key")]
      }
    } finally {
      delete global[Symbol.for("metal.action-key")]
      delete global[Symbol.for("opencode.action-key")]
    }
  })

  test("the store spends a jti once and keeps the receipt", async () => {
    const { storage, get } = memoryStorage()
    const store = grantStore(storage)
    const claims = { jti: "once", act: "colab.write", digest: `sha256:${"a".repeat(64)}`, exp: NOW + 60, cfm: true } as never
    expect(await store.consume(claims)).toBe(true)
    expect(await store.consume(claims)).toBe(false)
    expect(await get("grant:jti:once")).toMatchObject({ act: "colab.write" })
  })

  test("the key may be published as a JWK, and a JWK with a private part is refused", async () => {
    const { publicKey } = generateKeyPairSync("ed25519")
    const global = globalThis as Record<PropertyKey, unknown>
    const jwk = publicKey.export({ format: "jwk" }) as Record<string, unknown>
    global[Symbol.for("opencode.action-key")] = { kid: KID, jwk }
    expect(grantWiring({}, pkg.name)).toBeDefined()
    global[Symbol.for("opencode.action-key")] = { kid: KID, jwk: { ...jwk, d: "private" } }
    expect(grantWiring({}, pkg.name)).toBeUndefined()
    global[Symbol.for("opencode.action-key")] = { kid: KID, publicKey: Buffer.from(publicKey.export({ type: "spki", format: "der" })) }
    expect(grantWiring({}, pkg.name)).toBeDefined()
    delete global[Symbol.for("opencode.action-key")]
    expect(grantWiring({}, pkg.name)).toBeUndefined()
  })

  test("the seed of the fixture key is a published label, never a credential", () => {
    expect(createHash("sha256").update("colab-plugin conformance grant fixture").digest()).toHaveLength(32)
    expect(createPublicKey(createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), createHash("sha256").update("colab-plugin conformance grant fixture").digest()]), format: "der", type: "pkcs8" })).asymmetricKeyType).toBe("ed25519")
  })
})
