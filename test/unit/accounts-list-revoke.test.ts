import { describe, expect, it } from "vitest"
import { accountDetailsFor, accountsFor, registerColabAccounts } from "../../src/accounts.js"
import { createHandlers } from "../../src/handlers/index.js"
import { manifest, version } from "../../src/manifest.js"
import { loadOptions } from "../../src/options.js"
import { createAuth } from "../../src/provider/auth/index.js"
import { signInMetadata } from "../../src/provider/auth/credential.js"
import { SCOPES } from "../../src/provider/auth/scopes.js"
import { fakeDeps } from "../fakes/index.js"
import { FakeAuthContext, FakeAuthHost } from "../fakes/auth-host.js"
import { silentAccountEvents } from "../support/account-events.js"
import { invented } from "../support/invented.js"

const NOW = Date.parse("2026-11-17T09:00:00.000Z")
const CLIENT_ID = "123456789012-colabtest.apps.googleusercontent.com"
const CLIENT_SECRET = invented("GOCSPX-", "test-client-secret")

function credential(access: string, refresh: string, expiresAt: number) {
  const clientEntry = Object.fromEntries([
    ["clientId", CLIENT_ID],
    ["clientSecret", CLIENT_SECRET],
  ]) as unknown as { readonly clientId: string; readonly clientSecret: string }
  return {
    type: "oauth" as const,
    methodID: "google",
    access,
    refresh,
    expires: expiresAt,
    metadata: signInMetadata({
      client: { client: clientEntry, source: "pasted" },
      access: "read",
      requestedScopes: [SCOPES.openid, SCOPES.email, SCOPES.colaboratoryReadonly],
      grantedScopes: [SCOPES.openid, SCOPES.email, SCOPES.colaboratoryReadonly],
    }) as unknown as Record<string, unknown>,
  }
}

describe("multi-account registration, accounts_list and per-alias revoke", () => {
  it("registers, lists without resolving credentials, resolves and revokes default, work and personal independently", async () => {
    const raw = {
      access: "all",
      accounts: {
        default: {},
        work: {},
        personal: {},
      },
    }
    const options = loadOptions(raw)
    const host = new FakeAuthHost()
    host.credentials.set("colab", credential("stale-default", "ref-default", NOW - 1000))
    host.credentials.set("colab-work", credential("stale-work", "ref-work", NOW - 1000))
    host.credentials.set("colab-personal", credential("stale-personal", "ref-personal", NOW - 1000))

    let resolveCalls = 0
    const origResolve = host.resolve.bind(host)
    host.resolve = async (conn) => {
      resolveCalls += 1
      return origResolve(conn)
    }

    const baseCtx = new FakeAuthContext(host)
    const serverStatus = new Map<string, string>([
      ["colab", "connected"],
      ["colab-work", "connected"],
      ["colab-personal", "connected"],
    ])
    let pushEvent: ((event: unknown) => void) | undefined
    const ctx = {
      ...baseCtx,
      mcp: {
        ...baseCtx.mcp,
        list: async () => ({
          data: [...baseCtx.servers.values()].map((server) => ({
            name: server.name,
            integrationID: server.integrationID,
            status: { status: serverStatus.get(server.name) ?? "needs_auth" },
          })),
        }),
      },
      integration: {
        ...baseCtx.integration,
        connection: {
          ...baseCtx.integration.connection,
          active: async (id: string) => {
            const found = await host.active(id)
            if (!found) return undefined
            return { ...found, label: id === "colab" ? "Default\nColab" : id === "colab-work" ? "Work Colab" : "Personal Colab" }
          },
        },
      },
      event: {
        subscribe: ({ signal }: { readonly signal?: AbortSignal }) => ({
          [Symbol.asyncIterator]() {
            return {
              next: () =>
                new Promise((resolve) => {
                  if (signal?.aborted) {
                    resolve({ value: undefined, done: true })
                    return
                  }
                  pushEvent = (event) => resolve({ value: event, done: false })
                  signal?.addEventListener("abort", () => resolve({ value: undefined, done: true }), { once: true })
                }),
            }
          },
        }),
      },
    }

    let refreshCount = 0
    const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      refreshCount += 1
      const body = String(init?.body ?? "")
      const token = body.includes("ref-default") ? "fresh-default" : body.includes("ref-work") ? "fresh-work" : "fresh-personal"
      return new Response(JSON.stringify({ access_token: token, expires_in: 3600 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }) as typeof globalThis.fetch

    const integrationIDs = new Map<string, string>()
    const auth = createAuth({
      options,
      clock: { now: () => new Date(NOW) },
      fetch,
      host,
      integrationIDs,
    })

    const accounts = await registerColabAccounts(ctx as never, {
      manifest,
      rawOptions: raw,
      options,
      host,
      integrationIDs,
      onRevoke: (alias) => auth.revoke?.(alias),
    })

    try {
      expect([...baseCtx.servers.keys()].sort()).toEqual(["colab", "colab-personal", "colab-work"])
      expect(typeof baseCtx.integrations.get("colab")?.method?.revoke).toBe("function")
      expect(typeof baseCtx.integrations.get("colab-work")?.method?.revoke).toBe("function")
      expect(typeof baseCtx.integrations.get("colab-personal")?.method?.revoke).toBe("function")

      const { deps } = fakeDeps({ options: raw })
      const profiles = accountsFor(manifest, raw)
      const handlers = createHandlers({
        deps,
        manifest,
        version,
        hostVersion: "2.6.4",
        profiles,
        problems: [],
        accountEvents: silentAccountEvents,
        accountDetails: (profile) => accountDetailsFor(ctx as never, integrationIDs, profile),
      })

      // accounts_list reads non-secret details without calling host.resolve().
      const listed = await handlers.accounts_list!.run({}, {} as never)
      expect(resolveCalls).toBe(0)
      expect(listed).toEqual({
        accounts: [
          {
            account: "default",
            server: "colab",
            backend: "colab",
            mode: "interactive",
            integrationID: "colab",
            credentialID: "cred_colab",
            label: "Default Colab",
            active: true,
          },
          {
            account: "work",
            server: "colab-work",
            backend: "colab",
            mode: "interactive",
            integrationID: "colab-work",
            credentialID: "cred_colab-work",
            label: "Work Colab",
            active: true,
          },
          {
            account: "personal",
            server: "colab-personal",
            backend: "colab",
            mode: "interactive",
            integrationID: "colab-personal",
            credentialID: "cred_colab-personal",
            label: "Personal Colab",
            active: true,
          },
        ],
        trust: "untrusted",
      })
      await expect(handlers.accounts_list!.run({ extra: true }, {} as never)).rejects.toMatchObject({ refusal: { code: "INPUT_INVALID" } })

      // Populate refreshed in-memory cache for all three aliases.
      const signal = new AbortController().signal
      expect(await auth.token("default", [SCOPES.colaboratoryReadonly], signal)).toBe("fresh-default")
      expect(await auth.token("work", [SCOPES.colaboratoryReadonly], signal)).toBe("fresh-work")
      expect(await auth.token("personal", [SCOPES.colaboratoryReadonly], signal)).toBe("fresh-personal")
      expect(refreshCount).toBe(3)

      // Subsequent reads hit each alias's cached token without refreshing again.
      expect(await auth.token("default", [SCOPES.colaboratoryReadonly], signal)).toBe("fresh-default")
      expect(await auth.token("work", [SCOPES.colaboratoryReadonly], signal)).toBe("fresh-work")
      expect(refreshCount).toBe(3)

      // Native OAuth revoke on work clears only work's cached refresh entry; default remains cached.
      await baseCtx.integrations.get("colab-work")!.method!.revoke!()
      expect(await auth.token("default", [SCOPES.colaboratoryReadonly], signal)).toBe("fresh-default")
      expect(refreshCount).toBe(3)
      expect(await auth.token("work", [SCOPES.colaboratoryReadonly], signal)).toBe("fresh-work")
      expect(refreshCount).toBe(4)

      // Disconnecting personal via event stream clears only personal; default stays cached.
      host.credentials.delete("colab-personal")
      serverStatus.set("colab-personal", "needs_auth")
      pushEvent?.({ type: "mcp.status.changed", data: { server: "colab-personal" } })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(await auth.token("default", [SCOPES.colaboratoryReadonly], signal)).toBe("fresh-default")
      expect(refreshCount).toBe(4)
      await expect(auth.token("personal", [SCOPES.colaboratoryReadonly], signal)).rejects.toMatchObject({ code: "AUTH_REQUIRED" })
    } finally {
      await accounts.detach()
    }
  })
})
