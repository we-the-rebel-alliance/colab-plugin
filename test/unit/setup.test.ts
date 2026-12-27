/**
 * The plugin's own `Plugin.setup`, not just `register`: `src/index.ts` builds the grant wiring from the host's published
 * key and injected trusted journal and passes it to `register`. This suite drives the real setup, so removing
 * `{ grant }` there fails here even though `register` itself still verifies a grant it is given.
 *
 * The context is the smallest real one setup needs: the account registration, the handler table's doors, plugin
 * storage (never a grant ledger), an injected host journal and a fake RPC core that resolves a call to the handler
 * `register` installed under the plugin's id.
 */
import { generateKeyPairSync } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, test } from "vitest"
import { signGrant } from "@we-the-rebel-alliance/plugin-contract/grant"
import { manifestHash } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { GrantJournal } from "../../src/grant.js"
import { manifest, pkg } from "../../src/manifest.js"

const directory = mkdtempSync(join(tmpdir(), "colab-setup-"))
afterAll(() => rmSync(directory, { recursive: true, force: true }))

/** Setup wires the verifier with the real clock, so the grants here live in the real present. */
const NOW = Math.floor(Date.now() / 1000)
const KID = "host_2026_12"
const HASH = manifestHash(manifest)
const ACTION_KEY = Symbol.for("metal.action-key")

/** A durable `ctx.storage` over a Map, as the host gives it. */
function storage(): Record<string, unknown> {
  const values = new Map<string, unknown>()
  return {
    get: async (key: string) => values.get(key),
    set: async (key: string, value: unknown) => {
      values.set(key, value)
    },
    remove: async (key: string) => {
      values.delete(key)
    },
    scan: async ({ prefix }: { readonly prefix: string }) => ({ entries: [...values.entries()].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })) }),
  }
}

interface Installed {
  readonly id: string
  readonly handlers: Readonly<Record<string, (input: unknown, context: { readonly signal: AbortSignal; readonly error: (type: string, message: string, data: unknown) => Error }) => Promise<unknown>>>
}

/** The setup context: enough of the real 2.6.7 surface for `src/index.ts`, and a recording RPC core. */
function setupContext(runtime: { current?: Installed }, journal?: GrantJournal): Record<string, unknown> {
  const agent = { id: "build", permissions: [{ action: "*", resource: "*", effect: "allow" as const }] }
  const integration = async () => ({ dispose: async () => undefined })
  return {
    app: { version: "2.6.7" },
    location: { directory },
    options: {},
    storage: storage(),
    ...(journal === undefined ? {} : { journal }),
    event: { subscribe: async () => () => undefined },
    integration: {
      transform: integration,
      connection: {
        active: async () => undefined,
        resolve: async () => undefined,
        status: async () => undefined,
      },
      get: async () => ({ data: { methods: [] } }),
    },
    mcp: {
      transform: integration,
      list: async () => ({ data: [] }),
    },
    agent: {
      list: async () => ({ data: [agent] }),
      get: async () => ({ data: { permissions: agent.permissions } }),
      transform: async (callback: (editor: unknown) => void) => {
        callback({ list: () => [agent], update: () => undefined })
        return { dispose: async () => undefined }
      },
    },
    tool: {
      transform: async (callback: (editor: unknown) => void) => {
        callback({ namespace: () => undefined, add: () => undefined, list: () => [], update: () => undefined })
        return { dispose: async () => undefined }
      },
    },
    command: {
      transform: async (callback: (editor: unknown) => void) => {
        callback({ add: () => undefined })
        return { dispose: async () => undefined }
      },
    },
    skill: {
      transform: async (callback: (editor: unknown) => void) => {
        callback({ add: () => undefined })
        return { dispose: async () => undefined }
      },
    },
    session: {
      get: async () => ({ agent: "build", permissions: [] }),
      create: async () => ({ id: "s1" }),
      synthetic: async () => undefined,
    },
    permission: {
      assert: async () => undefined,
      hook: async () => ({ dispose: async () => undefined }),
    },
    rpc: {
      register: async (definition: { readonly id: string }, handlers: Installed["handlers"]) => {
        runtime.current = { id: definition.id, handlers }
        return { events: { emit: async () => undefined }, dispose: async () => undefined }
      },
    },
  }
}

/** Call one method the plugin's own setup registered; a refusal is the declared failure. */
async function call(runtime: { current?: Installed }, method: string, envelope: unknown): Promise<unknown> {
  const handler = runtime.current?.handlers[method]
  if (handler === undefined) throw new Error(`the plugin's setup registered no ${method}`)
  // Core fails the RPC call when the handler returns the value `context.error` made: a refusal rejects the call.
  const answer = await handler(envelope, {
    signal: new AbortController().signal,
    error: (type: string, message: string, data: unknown) => Object.assign(new Error(message), { type, data }),
  })
  if (answer instanceof Error) throw answer
  return answer
}

describe("Plugin.setup wires the grant verifier", () => {
  test("a host key and trusted journal published to setup let a grant commit a plan", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519")
    const seen = new Set<string>()
    const journal: GrantJournal = {
      async consume(claims) {
        if (seen.has(claims.jti)) return false
        seen.add(claims.jti)
        return true
      },
    }
    const host = globalThis as Record<PropertyKey, unknown>
    host[ACTION_KEY] = { kid: KID, publicKey: publicKey.export({ type: "spki", format: "pem" }) }
    const runtime: { current?: Installed } = {}
    try {
      const { default: plugin } = await import("../../src/index.js")
      const cleanup = await plugin.setup(setupContext(runtime, journal) as never)
      expect(runtime.current?.id).toBe("colab")

      // A plan the plugin does not hold is refused by the handler; a valid one is what the grant commits.
      const notHeld = await call(runtime, "plan_delete", { sessionID: "s1", input: { action: "runtime.delete", params: { runtime: "oc-setup" } } }).catch((error: unknown) => error)
      expect((notHeld as { data?: { code?: string } }).data?.code).toBe("INPUT_INVALID")
      // A local edit is the one plan that needs no Google sign-in, so it proves the whole setup path.
      const planned = (await call(runtime, "plan_edit", { sessionID: "s1", input: { path: "setup.ipynb", ops: [{ op: "create", cells: [] }] }, consumer: "consumer:colab" })) as { planId: string; method: string }
      expect(planned.method).toBe("edit")
      const input = { planId: planned.planId }
      const token = signGrant({
        key: privateKey,
        kid: KID,
        audience: pkg.name,
        consumer: "consumer:colab",
        capability: "colab.edit",
        account: "default",
        act: "colab.edit",
        manifest: HASH,
        iat: NOW - 5,
        exp: NOW + 55,
        jti: `setup_valid_${Math.random().toString(36).slice(2)}`,
        input,
        cfm: true,
      })
      // The grant is the confirmation: the commit runs, and writes exactly what the preview showed.
      const committed = (await call(runtime, "edit", { sessionID: "s1", input, grant: token, consumer: "consumer:colab" })) as { state?: string; output?: { path?: string } }
      expect(committed.state).toBe("ok")
      expect(committed.output?.path).toContain("setup.ipynb")
      expect(seen.size, "the legacy grant journal is not consulted; the plugin-local journal records single use").toBe(0)
      await cleanup?.()
    } finally {
      delete host[ACTION_KEY]
    }
  })

  test("a published key with only plugin-owned storage refuses the grant before dispatch", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519")
    const host = globalThis as Record<PropertyKey, unknown>
    host[ACTION_KEY] = { kid: KID, publicKey: publicKey.export({ type: "spki", format: "pem" }) }
    const runtime: { current?: Installed } = {}
    try {
      const { default: plugin } = await import("../../src/index.js")
      const cleanup = await plugin.setup(setupContext(runtime) as never)
      const planned = (await call(runtime, "plan_edit", { sessionID: "s1", input: { path: "no-journal.ipynb", ops: [{ op: "create", cells: [] }] } })) as { planId: string }
      const input = { planId: planned.planId }
      const token = signGrant({
        key: privateKey,
        kid: KID,
        audience: pkg.name,
        consumer: "consumer:colab",
        capability: "colab.edit",
        account: "default",
        act: "colab.edit",
        manifest: HASH,
        iat: NOW - 5,
        exp: NOW + 55,
        jti: "setup_no_journal_1",
        input,
        cfm: true,
      })
      const failure = await call(runtime, "edit", { sessionID: "s1", input, grant: token, consumer: "consumer:colab" }).catch((error: unknown) => error)
      expect((failure as { data?: { code?: string } }).data?.code).toBe("GRANT_INVALID")
      await cleanup?.()
    } finally {
      delete host[ACTION_KEY]
    }
  })

  test("no host key published leaves setup working and a grant-bearing call refused", async () => {
    const runtime: { current?: Installed } = {}
    const { default: plugin } = await import("../../src/index.js")
    const cleanup = await plugin.setup(setupContext(runtime) as never)
    try {
      expect(runtime.current?.id).toBe("colab")
      const failure = await call(runtime, "delete", { sessionID: "s1", input: { planId: "x" }, grant: "not-a-token", consumer: "consumer:colab" }).catch((error: unknown) => error)
      expect((failure as { data?: { code?: string } }).data?.code).toBe("GRANT_INVALID")
    } finally {
      await cleanup?.()
    }
  })
})
