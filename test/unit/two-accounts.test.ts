import { describe, expect, test } from "vitest"
import { registerColabAccounts } from "../../src/accounts.js"
import { registerCommands } from "../../src/commands.js"
import { ColabError } from "../../src/domain/errors.js"
import { createHandlers } from "../../src/handlers/index.js"
import { planWriteHandler, writeHandler } from "../../src/handlers/plan.js"
import { manifest, version } from "../../src/manifest.js"
import { loadOptions } from "../../src/options.js"
import { assertPlanOwner, currentMailtoOwnerId, mailtoOwner, ownerHash } from "../../src/provider/owner.js"
import { createSkillsSync } from "../../src/skills-sync.js"
import { encodeRunsCursor, listRuns } from "../../src/sources/runs.js"
import { fakeDeps } from "../fakes/index.js"
import { silentAccountEvents } from "../support/account-events.js"

function makeStorage() {
  const store = new Map<string, unknown>()
  return {
    get: async (key: string) => store.get(key),
    set: async (key: string, value: unknown) => {
      store.set(key, value)
    },
    delete: async (key: string) => {
      store.delete(key)
    },
    list: async (prefix = "") => [...store.keys()].filter((key) => key.startsWith(prefix)),
  }
}

function makeCtx(storage: ReturnType<typeof makeStorage>) {
  const servers = new Map<string, { name: string; config: unknown }>()
  return {
    storage,
    event: {
      subscribe: () => ({
        [Symbol.asyncIterator]: () => ({
          next: () => new Promise<IteratorResult<unknown>>(() => {}),
        }),
      }),
    },
    mcp: {
      list: async () => ({
        data: [...servers.entries()].map(([name]) => ({
          name,
          status: { status: "needs_auth" as const },
        })),
      }),
      transform: async (fn: (editor: { set: (name: string, config: unknown) => void; add: (name: string, config: unknown) => void; get: (name: string) => unknown; remove: (name: string) => void; list: () => unknown[] }) => void) => {
        fn({
          set: (name, config) => servers.set(name, { name, config }),
          add: (name, config) => servers.set(name, { name, config }),
          get: (name) => servers.get(name),
          remove: (name) => servers.delete(name),
          list: () => [...servers.values()],
        })
        return { dispose: async () => undefined }
      },
      reload: async () => undefined,
    },
    integration: {
      get: async () => ({ data: { methods: [] } }),
      transform: async () => ({ dispose: async () => undefined }),
      connection: {
        active: async () => undefined,
        resolve: async () => undefined,
      },
    },
  }
}

describe("two-accounts hardening", () => {
  test("mailtoOwner normalises valid emails and rejects control characters, lone surrogates and URI metacharacters", () => {
    expect(mailtoOwner("  Alice@Example.TEST ")).toEqual({ id: "mailto:alice@example.test", label: "alice@example.test" })
    expect(mailtoOwner("alice+tag@example.test?foo=1")).toBeUndefined()
    expect(mailtoOwner("alice@example.test#frag")).toBeUndefined()
    expect(mailtoOwner("alice@example.test/path")).toBeUndefined()
    expect(mailtoOwner("alice\\x@example.test")).toBeUndefined()
    expect(mailtoOwner("alice\u0000@example.test")).toBeUndefined()
    expect(mailtoOwner("alice\uD800@example.test")).toBeUndefined()
    expect(mailtoOwner("alice@..example.test")).toBeUndefined()
  })

  test("colab.runs binds cursors with owner hash o and refuses mismatched or unbound mailto cursors", async () => {
    const { deps } = fakeDeps({ options: { accounts: { work: {}, personal: {} } } })
    const alice = { id: "mailto:alice@example.test", label: "alice@example.test" }
    const bob = { id: "mailto:bob@example.test", label: "bob@example.test" }
    const page = await listRuns({ ledger: deps.ledger, clock: deps.clock, ledgerDays: 90 }, "work", alice, {
      source: "runs",
      account: "work",
      limit: 10,
    })
    await expect(
      listRuns({ ledger: deps.ledger, clock: deps.clock, ledgerDays: 90 }, "work", bob, {
        source: "runs",
        account: "work",
        cursor: page.cursor,
        limit: 10,
      }),
    ).rejects.toMatchObject({ refusal: { code: "CURSOR_INVALID" } })

    const unbound = encodeRunsCursor("work", {
      q: 0,
      w: "2026-11-20T09:00:00.000Z",
      t: "2026-11-20T09:00:00.000Z",
    })
    await expect(
      listRuns({ ledger: deps.ledger, clock: deps.clock, ledgerDays: 90 }, "work", alice, {
        source: "runs",
        account: "work",
        cursor: unbound,
        limit: 10,
      }),
    ).rejects.toMatchObject({ refusal: { code: "CURSOR_INVALID" } })

    const bound = encodeRunsCursor("work", {
      q: 0,
      w: "2026-11-20T09:00:00.000Z",
      t: "2026-11-20T09:00:00.000Z",
      o: ownerHash(alice.id),
    })
    const resumed = await listRuns({ ledger: deps.ledger, clock: deps.clock, ledgerDays: 90 }, "work", alice, {
      source: "runs",
      account: "work",
      cursor: bound,
      limit: 10,
    })
    expect(resumed.owner).toEqual(alice)
  })

  test("assertPlanOwner refuses owner swaps with ACCOUNT_MISMATCH and propagates CANCELLED and AUTH_REQUIRED", async () => {
    const signal = new AbortController().signal
    await expect(
      assertPlanOwner(
        { identity: async () => ({ email: "bob@example.test", verified: true }) },
        "work",
        "mailto:alice@example.test",
        signal,
      ),
    ).rejects.toMatchObject({ refusal: { code: "ACCOUNT_MISMATCH" } })

    await expect(
      assertPlanOwner(
        {
          identity: async () => {
            throw new ColabError("CANCELLED", "cancelled")
          },
        },
        "work",
        "mailto:alice@example.test",
        signal,
      ),
    ).rejects.toMatchObject({ code: "CANCELLED" })

    await expect(
      assertPlanOwner(
        {
          identity: async () => {
            throw new ColabError("AUTH_REQUIRED", "sign in again")
          },
        },
        "work",
        "mailto:alice@example.test",
        signal,
      ),
    ).rejects.toMatchObject({ code: "AUTH_REQUIRED" })
  })

  test("dynamic accounts_add and accounts_remove return strict outputs, reject default, and leave siblings live", async () => {
    const rawOptions = { accounts: { work: { access: "write" } } }
    const options = loadOptions(rawOptions)
    const storage = makeStorage()
    const ctx = makeCtx(storage)
    const revoked: string[] = []
    const accounts = await registerColabAccounts(ctx as never, {
      manifest,
      rawOptions,
      options,
      host: { active: async () => undefined, resolve: async () => undefined },
      deferSync: true,
      onRevoke: (alias) => {
        revoked.push(alias)
      },
    })
    try {
      await accounts.sync()
      const { deps } = fakeDeps({ options: rawOptions })
      const handlers = createHandlers({
        deps,
        manifest,
        version,
        hostVersion: "2.6.7",
        profiles: accounts.resolvedProfiles(),
        getProfiles: () => accounts.resolvedProfiles(),
        problems: accounts.problems(),
        accountEvents: silentAccountEvents,
        addAccount: (input) => accounts.add(input),
        removeAccount: (input) => accounts.remove(input),
      })

      await expect(handlers.accounts_add!.run({ alias: "default" }, {} as never)).rejects.toMatchObject({
        refusal: { code: "INPUT_INVALID" },
      })

      const added = (await handlers.accounts_add!.run({ label: "Second", ownerId: "mailto:second@example.test" }, {} as never)) as Record<string, unknown>
      expect(added.alias).toMatch(/^a[0-9a-f]{12}$/)
      expect(Object.values(added).every((value) => value !== undefined)).toBe(true)
      expect(accounts.resolvedProfiles().map((entry) => entry.alias)).toContain(added.alias)

      const removed = (await handlers.accounts_remove!.run({ alias: added.alias }, {} as never)) as Record<string, unknown>
      expect(removed).toMatchObject({ alias: added.alias, removed: true, problems: [] })
      expect(Object.values(removed).every((value) => value !== undefined)).toBe(true)
      expect(revoked).toEqual([added.alias])
      expect(accounts.resolvedProfiles().map((entry) => entry.alias)).toEqual(["work"])

      await expect(handlers.accounts_remove!.run({ alias: added.alias }, {} as never)).rejects.toMatchObject({
        refusal: { code: "ACCOUNT_UNKNOWN" },
      })
      await expect(
        handlers.accounts_add!.run({ profile: { backend: "colab", mode: "adc" } }, {} as never),
      ).rejects.toMatchObject({
        refusal: { code: "INPUT_INVALID" },
      })
    } finally {
      await accounts.detach()
    }
  })

  test("mailtoOwner rejects leading/trailing control characters and AbortError propagates", async () => {
    expect(mailtoOwner("\nalice@example.test")).toBeUndefined()
    expect(mailtoOwner("alice@example.test\r")).toBeUndefined()
    expect(mailtoOwner("\talice@example.test")).toBeUndefined()
    const abortErr = Object.assign(new Error("aborted"), { name: "AbortError" })
    const abortAuth = {
      identity: async () => {
        throw abortErr
      },
    }
    await expect(currentMailtoOwnerId(abortAuth, "work", new AbortController().signal)).rejects.toBe(abortErr)
    await expect(assertPlanOwner(abortAuth, "work", "mailto:alice@example.test", new AbortController().signal)).rejects.toBe(abortErr)
  })

  test("live sign-in notifies onAccountsChanged so quiet skills activate", async () => {
    const rawOptions = { accounts: { work: { access: "write" } } }
    const options = loadOptions(rawOptions)
    let connected = false
    let activeCred: { type: "credential"; id: string } | undefined
    let pushEvent: ((event: unknown) => void) | undefined
    let changedCalls = 0
    const fakeCtx = {
      app: { version: "2.6.7" },
      location: { directory: "/tmp" },
      options: rawOptions,
      mcp: {
        list: async () => ({
          data: [
            {
              name: "colab-work",
              integrationID: "int-work",
              status: { status: connected ? "connected" : "needs_auth" },
            },
          ],
        }),
        set: async () => undefined,
        reload: async () => undefined,
      },
      integration: {
        get: async () => ({ data: { methods: [] } }),
        transform: async () => ({ dispose: async () => undefined }),
        connection: {
          active: async () => activeCred,
          resolve: async () => undefined,
        },
      },
      event: {
        subscribe: () => ({
          [Symbol.asyncIterator]() {
            return {
              next: () =>
                new Promise<IteratorResult<unknown>>((resolve) => {
                  pushEvent = (value) => resolve({ value, done: false })
                }),
            }
          },
        }),
      },
    }
    const accounts = await registerColabAccounts(fakeCtx as never, {
      manifest,
      rawOptions,
      options,
      host: {
        active: async () => activeCred,
        resolve: async () => undefined,
      },
      integrationIDs: new Map(),
      onAccountsChanged: () => {
        changedCalls += 1
      },
    })
    try {
      const before = changedCalls
      connected = true
      activeCred = { type: "credential", id: "cred-1" }
      pushEvent?.({ type: "mcp.status.changed", data: { server: "colab-work" } })
      await expect.poll(() => changedCalls).toBeGreaterThan(before)
    } finally {
      await accounts.detach()
    }
  })

  test("setProblems clears stale registration problems and dynamic sibling references stay stable across add/remove", async () => {
    const rawOptions = { accounts: { work: { access: "write" } } }
    const options = loadOptions(rawOptions)
    const storage = makeStorage()
    const servers = new Map<string, { name: string; config: unknown }>()
    let failMcpTransform = true
    const ctx = {
      storage,
      event: {
        subscribe: () => ({
          [Symbol.asyncIterator]: () => ({
            next: () => new Promise<IteratorResult<unknown>>(() => {}),
          }),
        }),
      },
      mcp: {
        list: async () => ({
          data: [...servers.entries()].map(([name]) => ({
            name,
            integrationID: `int-${name}`,
            status: { status: "needs_auth" as const },
          })),
        }),
        transform: async (fn: (editor: { set: (name: string, config: unknown) => void; add: (name: string, config: unknown) => void; get: (name: string) => unknown; remove: (name: string) => void; list: () => unknown[] }) => void) => {
          if (failMcpTransform) throw new Error("transient mcp failure")
          fn({
            set: (name, config) => servers.set(name, { name, config }),
            add: (name, config) => servers.set(name, { name, config }),
            get: (name) => servers.get(name),
            remove: (name) => servers.delete(name),
            list: () => [...servers.values()],
          })
          return { dispose: async () => undefined }
        },
        reload: async () => undefined,
      },
      integration: {
        get: async () => ({ data: { methods: [] } }),
        transform: async () => ({ dispose: async () => undefined }),
        connection: {
          active: async () => undefined,
          resolve: async () => undefined,
        },
      },
    }
    const accounts = await registerColabAccounts(ctx as never, {
      manifest,
      rawOptions,
      options,
      host: { active: async () => undefined, resolve: async () => undefined },
      deferSync: true,
    })
    try {
      await accounts.sync()
      expect(accounts.problems().some((entry) => entry.includes("transient mcp failure"))).toBe(true)

      failMcpTransform = false
      const first = await accounts.add({ label: "First", ownerId: "mailto:first@example.test" })
      expect(accounts.problems().some((entry) => entry.includes("transient mcp failure"))).toBe(false)

      const firstRefBefore = accounts.resolvedProfiles().find((entry) => entry.alias === first.alias)
      const second = await accounts.add({ label: "Second", ownerId: "mailto:second@example.test" })
      expect(accounts.resolvedProfiles().find((entry) => entry.alias === first.alias)).toBe(firstRefBefore)

      await accounts.remove({ alias: second.alias })
      expect(accounts.resolvedProfiles().find((entry) => entry.alias === first.alias)).toBe(firstRefBefore)
    } finally {
      await accounts.detach()
    }
  })

  test("remove holds removingAliases across held.dispose() so concurrent attach cannot leak", async () => {
    const rawOptions = { accounts: { work: { access: "write" } } }
    const options = loadOptions(rawOptions)
    const storage = makeStorage()
    const servers = new Map<string, { name: string; config: unknown }>()
    let targetServer = ""
    let disposeEntered: (() => void) | undefined
    let releaseDispose: (() => void) | undefined
    const disposeStarted = new Promise<void>((resolve) => {
      disposeEntered = resolve
    })
    const disposeGate = new Promise<void>((resolve) => {
      releaseDispose = resolve
    })
    let dynTransforms = 0
    let pushEvent: ((event: unknown) => void) | undefined
    const revoked: string[] = []
    const ctx = {
      storage,
      event: {
        subscribe: () => ({
          [Symbol.asyncIterator]: () => ({
            next: () =>
              new Promise<IteratorResult<unknown>>((resolve) => {
                pushEvent = (value) => resolve({ value, done: false })
              }),
          }),
        }),
      },
      mcp: {
        list: async () => ({
          data: [...servers.entries()].map(([name]) => ({
            name,
            integrationID: `int-${name}`,
            status: { status: "needs_auth" as const },
          })),
        }),
        transform: async (fn: (editor: { set: (name: string, config: unknown) => void; add: (name: string, config: unknown) => void; get: (name: string) => unknown; remove: (name: string) => void; list: () => unknown[] }) => void) => {
          fn({
            set: (name, config) => servers.set(name, { name, config }),
            add: (name, config) => servers.set(name, { name, config }),
            get: (name) => servers.get(name),
            remove: (name) => servers.delete(name),
            list: () => [...servers.values()],
          })
          return { dispose: async () => undefined }
        },
        reload: async () => undefined,
      },
      integration: {
        get: async () => ({ data: { methods: [] } }),
        transform: async (fn: (editor: unknown) => void) => {
          let updatedId: string | undefined
          fn({
            get: (id: string) => ({ id, name: id }),
            update: () => undefined,
            method: {
              list: () => [],
              remove: () => undefined,
              update: (method: { integrationID?: string }) => {
                updatedId = method.integrationID
              },
            },
          })
          const id = updatedId as string | undefined
          const isTarget = typeof id === "string" && /^int-colab-a[0-9a-f]{12}$/u.test(id)
          if (isTarget) {
            targetServer = id.slice("int-".length)
            dynTransforms += 1
          }
          return {
            dispose: async () => {
              if (isTarget) {
                disposeEntered?.()
                await disposeGate
              }
            },
          }
        },
        connection: {
          active: async () => undefined,
          resolve: async () => undefined,
        },
      },
    }
    const accounts = await registerColabAccounts(ctx as never, {
      manifest,
      rawOptions,
      options,
      host: { active: async () => undefined, resolve: async () => undefined },
      deferSync: true,
      onRevoke: (alias) => {
        revoked.push(alias)
      },
    })
    try {
      await accounts.sync()
      const added = await accounts.add({ label: "Temp", ownerId: "mailto:temp@example.test" })
      targetServer = `colab-${added.alias}`
      await expect.poll(() => dynTransforms).toBe(1)

      const removePromise = accounts.remove({ alias: added.alias })
      await disposeStarted
      pushEvent?.({ type: "mcp.status.changed", data: { server: targetServer } })
      await Promise.resolve()
      await Promise.resolve()
      releaseDispose?.()
      await removePromise

      expect(dynTransforms).toBe(1)
      expect(revoked).toEqual([added.alias])
    } finally {
      releaseDispose?.()
      await accounts.detach()
    }
  })

  test("profiles preserves static raw profiles when storage is absent", async () => {
    const rawOptions = { accounts: { work: { access: "write" } } }
    const options = loadOptions(rawOptions)
    const ctx = makeCtx(undefined as never)
    const accounts = await registerColabAccounts(ctx as never, {
      manifest,
      rawOptions,
      options,
      host: { active: async () => undefined, resolve: async () => undefined },
      deferSync: true,
    })
    try {
      await accounts.sync()
      expect(accounts.profiles()).toEqual([{ alias: "work", profile: { access: "write" } }])
    } finally {
      await accounts.detach()
    }
  })

  test("plan_write and write refuse owner swap with ACCOUNT_MISMATCH", async () => {
    let email = "alice@example.test"
    const { deps, fakes } = fakeDeps({ options: { access: "all", accounts: { work: { access: "write" } } } })
    fakes.colab.tier = "SUBSCRIPTION_TIER_FREE"
    const depsWithIdentity = {
      ...deps,
      auth: {
        ...deps.auth,
        identity: async () => ({ email, verified: true }),
      },
    }
    const baseCall = {
      sessionID: "ses_swap",
      agent: "build",
      messageID: "msg_swap",
      id: "call_swap",
      signal: new AbortController().signal,
      progress: async () => undefined,
      account: "work",
      bus: { emit: async () => ({ ok: true }) },
      access: { rules: [] },
      unguardedAgents: async () => [],
      door: "rpc",
    }
    const plan = await planWriteHandler(depsWithIdentity).run(
      { action: "runtime.create", params: { spec: { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" } } },
      baseCall as never,
    )
    email = "bob@example.test"
    await expect(
      writeHandler(depsWithIdentity).run({ planId: "minted-swap" }, { ...baseCall, plan } as never),
    ).rejects.toMatchObject({ refusal: { code: "ACCOUNT_MISMATCH" } })
    expect(fakes.ledger.runtimes.size).toBe(0)
  })

  test("registerCommands reports no accounts configured when profiles are empty", async () => {
    const rawOptions = { accounts: {} }
    const options = loadOptions(rawOptions)
    const { deps } = fakeDeps({ options: rawOptions })
    const commands = new Map<string, { execute: (input: { sessionID: string; delivery: string }) => Promise<void> }>()
    const messages: string[] = []
    const cmd = await registerCommands(
      {
        command: {
          transform: async (fn: (editor: { add: (entry: { name: string; execute: (input: { sessionID: string; delivery: string }) => Promise<void> }) => void }) => void) => {
            fn({
              add: (entry) => commands.set(entry.name, entry),
            })
            return { dispose: async () => undefined }
          },
        },
        permission: {},
        session: {
          synthetic: async ({ text }: { text: string }) => {
            messages.push(text)
          },
        },
        agent: {},
      } as never,
      {
        deps,
        manifest,
        options,
        profiles: [],
        getProfiles: () => [],
        version,
        hostVersion: "2.6.7",
        host: { active: async () => undefined, resolve: async () => undefined },
      },
    )
    try {
      await commands.get("colab")!.execute({ sessionID: "s1", delivery: "inline" })
      await commands.get("colab-cleanup")!.execute({ sessionID: "s1", delivery: "inline" })
      expect(messages).toEqual(["Colab: no accounts are configured.", "Colab: no accounts are configured."])
    } finally {
      await cmd.dispose()
    }
  })

  test("createSkillsSync preserves active surfaces on error snapshots and retries rejections", async () => {
    const calls: boolean[] = []
    let fail = false
    const sync = createSkillsSync({
      initialConnected: true,
      fetchStatuses: async () => [{ state: "needs_sign_in" }],
      setConnected: async (connected) => {
        calls.push(connected)
        if (fail) throw new Error("transient")
      },
    })
    await sync.applyStatuses([{ state: "error" }])
    expect(calls).toEqual([])
    fail = true
    await sync.applyStatuses([{ state: "needs_sign_in" }])
    expect(calls).toEqual([false])
    fail = false
    await sync.applyStatuses([{ state: "needs_sign_in" }])
    expect(calls).toEqual([false, false])
    sync.dispose()
  })
})
