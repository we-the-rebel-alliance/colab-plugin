import { describe, expect, test } from "vitest"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { DYNAMIC_ACCOUNTS_STORAGE_KEY } from "@we-the-rebel-alliance/plugin-contract/accounts"
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import { dynamicAccountProfileProblems, PROFILE_SCHEMA, registerColabAccounts } from "../../src/accounts.js"
import { manifest, version } from "../../src/manifest.js"
import { loadOptions } from "../../src/options.js"
import {
  BROKER_DISCONNECTED_NEXT,
  BROKER_NOT_CONFIGURED_MESSAGE,
  BROKER_RATE_LIMITED_NEXT,
  brokerScopesFor,
  COLAB_CONNECTOR_KIND,
  createBrokerCredentialCache,
  hasHostBroker,
  isBrokerConnectorUnconfigured,
  isBrokerRateLimited,
  REFRESH_MARGIN_MS,
} from "../../src/provider/auth/broker.js"
import { createAuth } from "../../src/provider/auth/index.js"
import { SCOPES } from "../../src/provider/auth/scopes.js"
import { statusHandler } from "../../src/handlers/status.js"
import { fakeDeps, FakeClock } from "../fakes/index.js"
import { FakeAuthHost } from "../fakes/auth-host.js"
import { silentAccountEvents } from "../support/account-events.js"
import { invented } from "../support/invented.js"

const NOW = new Date("2026-12-28T10:00:00.000Z")

interface BrokerRequestRecord {
  readonly kind?: unknown
  readonly scope?: unknown
  readonly sessionID?: unknown
  readonly forceRefresh?: unknown
  readonly authorization?: string
}

interface BrokerBehaviour {
  status: number
  body: unknown
}

async function startStandInBroker(respond: (request: BrokerRequestRecord, index: number) => BrokerBehaviour) {
  const requests: BrokerRequestRecord[] = []
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = []
    req.on("data", (chunk: Buffer) => chunks.push(chunk))
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8")
      let parsed: Record<string, unknown> = {}
      try {
        parsed = JSON.parse(raw) as Record<string, unknown>
      } catch {
        parsed = {}
      }
      const record: BrokerRequestRecord = {
        kind: parsed.kind,
        scope: parsed.scope,
        sessionID: parsed.sessionID,
        forceRefresh: parsed.forceRefresh,
        ...(typeof req.headers.authorization === "string" ? { authorization: req.headers.authorization } : {}),
      }
      requests.push(record)
      const behaviour = respond(record, requests.length - 1)
      res.writeHead(behaviour.status, { "content-type": "application/json" })
      res.end(JSON.stringify(behaviour.body))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  if (address === null || typeof address === "string") {
    throw new Error("Stand-in broker failed to bind a loopback TCP port.")
  }
  const url = `http://127.0.0.1:${address.port}/connector-token`
  return {
    url,
    requests,
    async close() {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
    },
  }
}

function makeCall(sessionID = "ses_broker_1"): MethodCall {
  return {
    sessionID,
    agent: "build",
    messageID: "msg_1",
    id: "call_1",
    signal: new AbortController().signal,
    account: "default",
    bus: { emit: async () => ({ ok: true }) },
    access: { rules: [] },
    unguardedAgents: async () => ({ ok: true, agents: [] }),
    door: "tool",
    traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
    progress: async () => undefined,
  } as unknown as MethodCall
}

function makeStorage(initial: Readonly<Record<string, unknown>> = {}) {
  const store = new Map<string, unknown>(Object.entries(initial))
  return {
    raw: store,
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

describe("connectorToken broker lifecycle for colab", () => {
  test("uses connector kind colab, never gws, and computes exact scopes per backend and access", () => {
    expect(COLAB_CONNECTOR_KIND).toBe("colab")
    expect(COLAB_CONNECTOR_KIND).not.toBe("gws")

    expect(brokerScopesFor({ backend: "colab", drive: false, access: "read" }, [SCOPES.colaboratoryReadonly])).toEqual([
      "openid",
      "https://www.googleapis.com/auth/userinfo.email",
      "https://www.googleapis.com/auth/colaboratory.readonly",
    ])
    expect(brokerScopesFor({ backend: "colab", drive: true, access: "read" }, [SCOPES.colaboratoryReadonly])).toEqual([
      "openid",
      "https://www.googleapis.com/auth/userinfo.email",
      "https://www.googleapis.com/auth/colaboratory.readonly",
      "https://www.googleapis.com/auth/drive.file",
    ])
    expect(brokerScopesFor({ backend: "colab", drive: false, access: "write" }, [SCOPES.colaboratory])).toEqual([
      "openid",
      "https://www.googleapis.com/auth/userinfo.email",
      "https://www.googleapis.com/auth/colaboratory",
    ])
    expect(brokerScopesFor({ backend: "colab", drive: true, access: "write" }, [SCOPES.colaboratory])).toEqual([
      "openid",
      "https://www.googleapis.com/auth/userinfo.email",
      "https://www.googleapis.com/auth/colaboratory",
      "https://www.googleapis.com/auth/drive.file",
    ])
    expect(brokerScopesFor({ backend: "enterprise", drive: false, access: "read" }, [SCOPES.cloudPlatform])).toEqual([
      "openid",
      "https://www.googleapis.com/auth/userinfo.email",
      "https://www.googleapis.com/auth/cloud-platform",
    ])
  })

  test("auto-broker mode activates only for unconfigured consumer accounts when a host broker is present", () => {
    const hostEnv = { OPENCODE_CONNECTOR_TOKEN_URL: "http://127.0.0.1:4999/connector-token" }
    expect(hasHostBroker(undefined, {})).toBe(false)
    expect(hasHostBroker(undefined, hostEnv)).toBe(true)

    expect(loadOptions({}, {}).accounts[0]?.mode).toBe("interactive")
    expect(loadOptions({}, hostEnv).accounts[0]?.mode).toBe("broker")
    expect(loadOptions({ accounts: { default: {} } }, hostEnv).accounts[0]?.mode).toBe("broker")
    expect(loadOptions({ accounts: { default: { mode: "broker" } } }, {}).accounts[0]?.mode).toBe("broker")
    expect(PROFILE_SCHEMA.properties.mode.enum).toContain("broker")

    expect(loadOptions({ oauthClient: "123456789012-test.apps.googleusercontent.com:secret" }, hostEnv).accounts[0]?.mode).toBe("interactive")
    expect(loadOptions({ accounts: { default: { oauthClient: "123456789012-test.apps.googleusercontent.com:secret" } } }, hostEnv).accounts[0]?.mode).toBe("interactive")
    expect(loadOptions({ accounts: { default: { mode: "interactive" } } }, hostEnv).accounts[0]?.mode).toBe("interactive")
    expect(loadOptions({ accounts: { default: { tokenEnv: "COLAB_TOKEN" } } }, hostEnv).accounts[0]?.mode).toBe("interactive")
    expect(loadOptions({ accounts: { default: { mode: "token", tokenEnv: "COLAB_TOKEN" } } }, hostEnv).accounts[0]?.mode).toBe("token")
    expect(loadOptions({ accounts: { work: { backend: "enterprise", project: "p", region: "us-central1" } } }, hostEnv).accounts[0]?.mode).toBe("interactive")
    expect(loadOptions({ accounts: { work: { backend: "enterprise", mode: "adc", project: "p", region: "us-central1" } } }, hostEnv).accounts[0]?.mode).toBe("adc")
  })

  test("recognises rate-limit ceilings and unconfigured admin connector answers", () => {
    expect(isBrokerRateLimited("RATE_LIMITED", "any text")).toBe(true)
    expect(isBrokerRateLimited("UNAVAILABLE", "the host answered 429")).toBe(true)
    expect(isBrokerRateLimited("UNAVAILABLE", "hourly host token ceiling reached")).toBe(true)
    expect(isBrokerRateLimited("UNAVAILABLE", "hourly host token ceiling exceeded")).toBe(true)
    expect(isBrokerRateLimited("UNAVAILABLE", "the host answered 503")).toBe(false)

    expect(isBrokerConnectorUnconfigured("UNAVAILABLE", "the host connector token endpoint answered 404")).toBe(true)
    expect(isBrokerConnectorUnconfigured("NEEDS_SIGN_IN", "no connector configured for colab")).toBe(true)
    expect(isBrokerConnectorUnconfigured("PERMISSION_DENIED", "connector_not_configured")).toBe(true)
    expect(isBrokerConnectorUnconfigured("NEEDS_SIGN_IN", "not authorised")).toBe(false)
  })

  test("full lifecycle: unconfigured, connected, read call, renewal, disconnect and HTTP 429 rate limit", async () => {
    let phase: "unconfigured" | "connected" | "renewed" | "disconnected" | "rate_limited" = "unconfigured"
    const clock = new FakeClock(NOW)
    const firstToken = invented("ya29.", "broker-token-1")
    const renewedToken = invented("ya29.", "broker-token-2")

    const broker = await startStandInBroker(() => {
      if (phase === "unconfigured") {
        return { status: 404, body: { error: "no connector configured for colab" } }
      }
      if (phase === "connected") {
        return {
          status: 200,
          body: {
            ["accessToken"]: firstToken,
            expiresAt: Math.floor((clock.now().getTime() + 120_000) / 1000),
            email: "alice@example.test",
            grantedScopes: [SCOPES.openid, SCOPES.email, SCOPES.colaboratoryReadonly, SCOPES.driveFile],
          },
        }
      }
      if (phase === "renewed") {
        return {
          status: 200,
          body: {
            ["accessToken"]: renewedToken,
            expiresAt: Math.floor((clock.now().getTime() + 300_000) / 1000),
            email: "alice@example.test",
            grantedScopes: [SCOPES.openid, SCOPES.email, SCOPES.colaboratoryReadonly, SCOPES.driveFile],
          },
        }
      }
      if (phase === "disconnected") {
        return { status: 401, body: { error: "signed_out" } }
      }
      return { status: 429, body: { error: "hourly host token ceiling reached" } }
    })

    try {
      const env = { OPENCODE_CONNECTOR_TOKEN_URL: broker.url }
      const options = loadOptions({}, env)
      expect(options.accounts[0]?.mode).toBe("broker")
      const auth = createAuth({ options, clock, env })
      const { deps } = fakeDeps({ options: {} })
      const liveDeps = { ...deps, auth, clock }
      const status = statusHandler({
        manifest,
        version,
        hostVersion: "2.6.7",
        profiles: options.accounts,
        problems: [],
        deps: liveDeps,
        accountEvents: silentAccountEvents,
      })

      // 1. Unconfigured admin connector -> needs_sign_in with exact message, quiet, not error.
      const unconfigured = (await status.run({}, makeCall("ses_1"))) as {
        state: string
        nextStep: string | null
        accounts: readonly { alias: string; state: string; reason?: string }[]
      }
      expect(unconfigured.state).toBe("needs_sign_in")
      expect(unconfigured.accounts[0]?.state).toBe("needs_sign_in")
      expect(unconfigured.accounts[0]?.reason).toBe(BROKER_NOT_CONFIGURED_MESSAGE)
      expect(unconfigured.nextStep).toBe(BROKER_NOT_CONFIGURED_MESSAGE)
      expect(broker.requests[0]?.kind).toBe("colab")
      expect(broker.requests[0]?.kind).not.toBe("gws")

      // 2. Enter client + connect -> ready with mailto: owner.id.
      phase = "connected"
      const ready = (await status.run({}, makeCall("ses_1"))) as {
        state: string
        nextStep: string | null
        accounts: readonly { alias: string; state: string; owner?: { id: string; label: string } }[]
      }
      expect(ready.state).toBe("ready")
      expect(ready.nextStep).toBeNull()
      expect(ready.accounts[0]?.state).toBe("ready")
      expect(ready.accounts[0]?.owner?.id).toBe("mailto:alice@example.test")

      // 3. One reading call using the broker token (reuses cache, kind colab, exact scopes, sessionID preserved).
      const beforeReadCount = broker.requests.length
      const token1 = await auth.token("default", [SCOPES.colaboratoryReadonly], new AbortController().signal, { sessionID: "ses_1" })
      expect(token1).toBe(firstToken)
      expect(broker.requests.length).toBe(beforeReadCount)
      const connectRequest = broker.requests[broker.requests.length - 1]
      expect(connectRequest?.kind).toBe("colab")
      expect(connectRequest?.kind).not.toBe("gws")
      expect(connectRequest?.sessionID).toBe("ses_1")
      expect(connectRequest?.scope).toBe(
        [SCOPES.openid, SCOPES.email, SCOPES.colaboratoryReadonly, SCOPES.driveFile].join(" "),
      )

      // 4. Renewal: near-expiry within REFRESH_MARGIN_MS refreshes automatically, and forceRefresh refreshes immediately.
      phase = "renewed"
      clock.advance(120_000 - REFRESH_MARGIN_MS)
      const nearExpiryToken = await auth.token("default", [SCOPES.colaboratoryReadonly], new AbortController().signal, { sessionID: "ses_1" })
      expect(nearExpiryToken).toBe(renewedToken)
      expect(broker.requests[broker.requests.length - 1]?.forceRefresh).toBe(true)

      const countBeforeForced = broker.requests.length
      const forcedToken = await auth.token("default", [SCOPES.colaboratoryReadonly], new AbortController().signal, {
        sessionID: "ses_1",
        forceRefresh: true,
      })
      expect(forcedToken).toBe(renewedToken)
      expect(broker.requests.length).toBe(countBeforeForced + 1)
      expect(broker.requests[broker.requests.length - 1]?.forceRefresh).toBe(true)

      // 5. Disconnect -> revoke clears cache, broker answers 401, status returns needs_sign_in quietly.
      phase = "disconnected"
      auth.revoke?.("default")
      const disconnected = (await status.run({}, makeCall("ses_1"))) as {
        state: string
        nextStep: string | null
        accounts: readonly { alias: string; state: string }[]
      }
      expect(disconnected.state).toBe("needs_sign_in")
      expect(disconnected.accounts[0]?.state).toBe("needs_sign_in")
      expect(disconnected.nextStep).toBe(BROKER_DISCONNECTED_NEXT)

      // 6. HTTP 429 rate limit -> RATE_LIMITED without "could not be reached" or "sign in again".
      phase = "rate_limited"
      await expect(
        auth.token("default", [SCOPES.colaboratoryReadonly], new AbortController().signal, { sessionID: "ses_1" }),
      ).rejects.toMatchObject({
        code: "RATE_LIMITED",
        next: BROKER_RATE_LIMITED_NEXT,
      })
      const rateLimited = (await status.run({}, makeCall("ses_1"))) as {
        state: string
        nextStep: string | null
        accounts: readonly { alias: string; state: string; reason?: string }[]
      }
      expect(rateLimited.state).toBe("error")
      expect(rateLimited.accounts[0]?.reason).toContain("RATE_LIMITED")
      expect(rateLimited.accounts[0]?.reason?.toLowerCase()).not.toContain("could not be reached")
      expect(rateLimited.accounts[0]?.reason?.toLowerCase()).not.toContain("sign in again")
    } finally {
      await broker.close()
    }
  })

  test("falls back to synthetic colab:account:<alias> owner when broker returns no email", async () => {
    const broker = await startStandInBroker(() => ({
      status: 200,
      body: {
        accessToken: invented("ya29.", "no-email-token"),
        expiresIn: 300,
        grantedScopes: [SCOPES.openid, SCOPES.email, SCOPES.colaboratoryReadonly, SCOPES.driveFile],
      },
    }))
    try {
      const env = { OPENCODE_CONNECTOR_TOKEN_URL: broker.url }
      const options = loadOptions({ accounts: { default: { mode: "broker" } } }, env)
      const clock = new FakeClock(NOW)
      const auth = createAuth({ options, clock, env })
      const { deps } = fakeDeps({ options: { accounts: { default: { mode: "broker" } } } })
      const status = statusHandler({
        manifest,
        version,
        hostVersion: "2.6.7",
        profiles: options.accounts,
        problems: [],
        deps: { ...deps, auth, clock },
        accountEvents: silentAccountEvents,
      })
      const answer = (await status.run({}, makeCall("ses_no_email"))) as {
        state: string
        accounts: readonly { owner?: { id: string } }[]
      }
      expect(answer.state).toBe("ready")
      expect(answer.accounts[0]?.owner?.id).toBe("colab:account:default")
    } finally {
      await broker.close()
    }
  })

  test("7. accounts_add and stored dynamic profiles enforce closed allowlist without deleting invalid records", async () => {
    const forbiddenProfiles: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
      tokenenv: { tokenEnv: "MY_TOKEN" },
      bucket: { outputBucket: "gs://example-bucket/out" },
      oauthclient: { oauthClient: "123456789012-test.apps.googleusercontent.com:secret" },
      sa: { serviceAccount: "runner@example-project.iam.gserviceaccount.com" },
      imp: { impersonate: "runner@example-project.iam.gserviceaccount.com" },
      brokercfg: { broker: { endpoint: "https://example.invalid/broker" } },
      urlclient: { clientId: "https://example.invalid/client.json" },
      urloauthclient: { oauth: { clientId: "https://example.invalid/client.json" } },
      modetoken: { mode: "token" },
      modeadc: { mode: "adc" },
      urlscope: { scopes: ["https://example.invalid/scope"] },
      ipv6scope: { scopes: ["::1"] },
      colonscope: { scopes: ["127.0.0.1:"] },
      schemeless: { scopes: ["file:secret"] },
    }

    for (const [alias, profile] of Object.entries(forbiddenProfiles)) {
      const problems = dynamicAccountProfileProblems(profile, { access: "read" })
      expect(problems.length, alias).toBeGreaterThan(0)
    }

    expect(dynamicAccountProfileProblems({ access: "write" }, { access: "read" }).length).toBeGreaterThan(0)
    expect(dynamicAccountProfileProblems({ access: "read", mode: "broker" }, { access: "read" })).toEqual([])
    expect(dynamicAccountProfileProblems({ access: "read", mode: "interactive" }, { access: "read" })).toEqual([])

    // Policy-only profiles accepted by the older manifest schema: applyProfiles skips invalid entries, keeps "good", and leaves storage intact.
    const policyOnlyKeys = ["tokenenv", "bucket", "oauthclient", "sa", "imp", "modetoken", "modeadc", "urlscope"] as const
    const storedInvalidPolicy = policyOnlyKeys.map((alias) => ({
      alias,
      profile: forbiddenProfiles[alias]!,
      addedAt: NOW.toISOString(),
    }))
    const storedValid = {
      alias: "good",
      profile: { access: "read", mode: "broker" },
      addedAt: NOW.toISOString(),
    }
    const storage = makeStorage({
      [DYNAMIC_ACCOUNTS_STORAGE_KEY]: [...storedInvalidPolicy, storedValid],
    })
    const ctx = makeCtx(storage)
    const rawOptions = { accounts: { reader: { access: "read", drive: false } } }
    const options = loadOptions(rawOptions, {})
    const problems: string[] = []
    const accounts = await registerColabAccounts(ctx as never, {
      manifest,
      rawOptions,
      options,
      host: new FakeAuthHost(),
      problems,
    })
    try {
      const loadedAliases = accounts.resolvedProfiles().map((entry) => entry.alias)
      expect(loadedAliases).toEqual(["reader", "good"])
      for (let i = 0; i < policyOnlyKeys.length; i += 1) {
        const alias = policyOnlyKeys[i]!
        expect(loadedAliases).not.toContain(alias)
        expect(problems.some((line) => line.startsWith(`accounts.dynamic.v1[${i}].profile`) || line.startsWith(`accounts.${alias}:`))).toBe(true)
      }

      const persisted = (await storage.get(DYNAMIC_ACCOUNTS_STORAGE_KEY)) as readonly { alias: string }[]
      expect(persisted.map((entry) => entry.alias)).toEqual([...policyOnlyKeys, "good"])

      for (const [alias, profile] of Object.entries(forbiddenProfiles)) {
        await expect(accounts.add({ alias: `add${alias}`, profile })).rejects.toMatchObject({ code: "INPUT_INVALID" })
      }
      await expect(accounts.add({ alias: "escalate", profile: { access: "write" } })).rejects.toMatchObject({
        code: "INPUT_INVALID",
      })
      await expect(accounts.add({ alias: "barehost", profile: { clientId: "127.0.0.1:8080" } })).rejects.toMatchObject({
        code: "INPUT_INVALID",
      })
      await expect(accounts.add({ alias: "bareipv6", profile: { oauth: { clientId: "[::1]:8080" } } })).rejects.toMatchObject({
        code: "INPUT_INVALID",
      })
      await expect(accounts.add({ alias: "extrascope", profile: { scopes: ["drive.readonly"] } })).rejects.toMatchObject({
        code: "INPUT_INVALID",
      })
      // On dirty storage, manager.add refuses to overwrite storage (never deleting invalid records).
      await expect(accounts.add({ alias: "reader2", profile: {} })).rejects.toMatchObject({ code: "INPUT_INVALID" })
      expect(((await storage.get(DYNAMIC_ACCOUNTS_STORAGE_KEY)) as readonly { alias: string }[]).map((entry) => entry.alias)).toEqual([
        ...policyOnlyKeys,
        "good",
      ])

      // On clean storage, omitting access/drive inherits the first account's read-only access and drive: false.
      const cleanAccounts = await registerColabAccounts(makeCtx(makeStorage()) as never, {
        manifest,
        rawOptions,
        options: loadOptions(rawOptions, {}),
        host: new FakeAuthHost(),
        problems: [],
      })
      try {
        const readerAdded = await cleanAccounts.add({ alias: "reader2", profile: {} })
        expect(readerAdded.alias).toBe("reader2")
        const resolvedReader = cleanAccounts.resolvedProfiles().find((entry) => entry.alias === "reader2")
        expect(resolvedReader?.access).toBe("read")
        expect(resolvedReader?.drive).toBe(false)
      } finally {
        await cleanAccounts.detach()
      }
    } finally {
      await accounts.detach()
    }

    // Schema-rejected profiles (broker/clientId URLs) also load none and leave storage untouched.
    const schemaRejectedKeys = ["brokercfg", "urlclient", "urloauthclient"] as const
    const schemaStorage = makeStorage({
      [DYNAMIC_ACCOUNTS_STORAGE_KEY]: [
        ...schemaRejectedKeys.map((alias) => ({ alias, profile: forbiddenProfiles[alias]!, addedAt: NOW.toISOString() })),
        storedValid,
      ],
    })
    const schemaProblems: string[] = []
    const schemaAccounts = await registerColabAccounts(makeCtx(schemaStorage) as never, {
      manifest,
      rawOptions,
      options: loadOptions(rawOptions, {}),
      host: new FakeAuthHost(),
      problems: schemaProblems,
    })
    try {
      expect(schemaAccounts.resolvedProfiles().map((entry) => entry.alias)).toEqual(["reader", "good"])
      expect(schemaProblems.length).toBeGreaterThan(0)
      const persisted = (await schemaStorage.get(DYNAMIC_ACCOUNTS_STORAGE_KEY)) as readonly { alias: string }[]
      expect(persisted.map((entry) => entry.alias)).toEqual([...schemaRejectedKeys, "good"])
    } finally {
      await schemaAccounts.detach()
    }
  })

  test("8. abort maps to CANCELLED, broker edge cases fail closed, and omitted access inherits the first account", async () => {
    expect(isBrokerConnectorUnconfigured("PERMISSION_DENIED", "bridge status: 404")).toBe(true)
    expect(isBrokerConnectorUnconfigured("PERMISSION_DENIED", "access denied")).toBe(false)
    expect(isBrokerRateLimited("UNAVAILABLE", "bridge status=429")).toBe(true)
    expect(brokerScopesFor({ backend: "colab", access: "read", drive: false }, [SCOPES.colaboratory])).toEqual([
      "openid",
      "https://www.googleapis.com/auth/userinfo.email",
      SCOPES.colaboratoryReadonly,
    ])

    const store = globalThis as unknown as Record<symbol, unknown>
    const key = Symbol.for("opencode.plugin.connectorToken")
    const prev = store[key]
    try {
      const ac = new AbortController()
      store[key] = async () => {
        ac.abort()
        return { ok: false, status: 401, message: "aborted" }
      }
      const cache = createBrokerCredentialCache({ env: {} })
      await expect(cache("default", { backend: "colab", access: "read", drive: false }, ac.signal)).rejects.toMatchObject({
        code: "CANCELLED",
      })

      store[key] = async () => ({ ok: true, accessToken: invented("omitted") })
      const cred = await cache("omitted", { backend: "colab", access: "read", drive: false }, new AbortController().signal, {
        sessionID: "ses_omitted",
      })
      expect(cred.grantedScopes).toEqual([])
      expect(cred.scopesReported).toBe(false)
    } finally {
      if (prev === undefined) delete store[key]
      else store[key] = prev
    }

    const writeRaw = { accounts: { writer: { access: "write", drive: true } } }
    const writeAccounts = await registerColabAccounts(makeCtx(makeStorage()) as never, {
      manifest,
      rawOptions: writeRaw,
      options: loadOptions(writeRaw, {}),
      host: new FakeAuthHost(),
      problems: [],
    })
    try {
      await writeAccounts.add({ alias: "omitted", profile: {} })
      const omitted = writeAccounts.resolvedProfiles().find((entry) => entry.alias === "omitted")
      expect(omitted?.access).toBe("write")
      expect(omitted?.drive).toBe(true)
      await expect(writeAccounts.add({ alias: "undefkey", profile: { tokenEnv: undefined } })).rejects.toMatchObject({
        code: "INPUT_INVALID",
      })
      const nonEnum: Record<string, unknown> = {}
      Object.defineProperty(nonEnum, "tokenEnv", { value: "SECRET", enumerable: false })
      await expect(writeAccounts.add({ alias: "nonenum", profile: nonEnum })).rejects.toMatchObject({
        code: "INPUT_INVALID",
      })
    } finally {
      await writeAccounts.detach()
    }

    const emptyRaw = { accounts: {} }
    const emptyAccounts = await registerColabAccounts(makeCtx(makeStorage()) as never, {
      manifest,
      rawOptions: emptyRaw,
      options: loadOptions(emptyRaw, {}),
      host: new FakeAuthHost(),
      problems: [],
    })
    try {
      await expect(emptyAccounts.add({ alias: "escalate", profile: { access: "write" } })).rejects.toMatchObject({
        code: "INPUT_INVALID",
      })
      await expect(emptyAccounts.add({ alias: "scope", profile: { scopes: ["drive.file"] } })).rejects.toMatchObject({
        code: "INPUT_INVALID",
      })
    } finally {
      await emptyAccounts.detach()
    }
  })
})
