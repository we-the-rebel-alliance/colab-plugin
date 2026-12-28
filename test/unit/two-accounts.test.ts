import { describe, expect, test } from "vitest"
import { registerColabAccounts } from "../../src/accounts.js"
import { ColabError } from "../../src/domain/errors.js"
import { createHandlers } from "../../src/handlers/index.js"
import { manifest, version } from "../../src/manifest.js"
import { loadOptions } from "../../src/options.js"
import { assertPlanOwner, mailtoOwner, ownerHash } from "../../src/provider/owner.js"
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
    } finally {
      await accounts.detach()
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
