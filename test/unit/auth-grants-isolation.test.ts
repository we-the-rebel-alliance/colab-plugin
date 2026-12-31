/**
 * Granted rights, account presentation and alias isolation over the real sign-in method, auth port, handlers and
 * register: the form shows every requested scope before connection, the test provider returns a strict subset, probe and
 * status show only the confirmed grant and verified account, a refresh into a narrower grant replaces what is shown and
 * enforced, a different or expired account cannot substitute for the planned account, and a denied upload or job has no
 * effect. The provider is a local recording fetch and synthetic host credential store only.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, test } from "vitest"
import { connectionPage, connectionView } from "@we-the-rebel-alliance/plugin-contract/presentation"
import { register } from "@we-the-rebel-alliance/plugin-contract/register"
import { createHandlers } from "../../src/handlers/index.js"
import { manifest, version } from "../../src/manifest.js"
import { loadOptions } from "../../src/options.js"
import { authMethodsFor, createAuth } from "../../src/provider/auth/index.js"
import type { HostCredential } from "../../src/provider/auth/host.js"
import { readSignIn } from "../../src/provider/auth/credential.js"
import { SCOPES, accountScopes, shortScopes } from "../../src/provider/auth/scopes.js"
import type { RuntimeRecord } from "../../src/provider/ports.js"
import { FakeClock, fakeDeps } from "../fakes/index.js"
import { FakeAuthHost } from "../fakes/auth-host.js"
import { FakeHttp, idToken, storedCredential, tokenResponse } from "../fakes/auth-http.js"
import { silentAccountEvents } from "../support/account-events.js"
import { invented } from "../support/invented.js"
import { DeclaredFailure, grantHarness } from "../support/register-harness.js"

const NOW = Date.parse("2026-11-17T09:00:00.000Z")
const CONSUMER = "consumer:colab"
const CLIENT_ID = "123456789012-colabtest.apps.googleusercontent.com"
const REQUESTED_WRITE = accountScopes({ backend: "colab", access: "write", drive: true }, "write")
const GRANTED_SUBSET = [SCOPES.openid, SCOPES.email, SCOPES.driveFile]

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function temporary(): string {
  const directory = mkdtempSync(join(tmpdir(), "colab-auth-grants-"))
  directories.push(directory)
  return directory
}

async function completeSignIn(
  method: { readonly authorize: (answer: Record<string, unknown>) => Promise<unknown> },
  http: FakeHttp,
  code: string,
): Promise<HostCredential> {
  http.route(
    (url) => url.host === "oauth2.googleapis.com" && url.pathname === "/token",
    (call) => {
      const body = new URLSearchParams(call.body)
      const chosen = body.get("code")
      if (chosen !== "work" && chosen !== "personal") return new Response("{}", { status: 400 })
      return new Response(
        JSON.stringify(
          tokenResponse({
            access: invented("ya29.", `synthetic-${chosen}`),
            refresh: `synthetic-refresh-${chosen}`,
            expiresIn: 3600,
            scopes: chosen === "work" ? GRANTED_SUBSET : [...REQUESTED_WRITE],
            idToken: idToken({ email: `${chosen}@example.test`, clientId: CLIENT_ID, now: Date.now() }),
          }),
        ),
        { status: 200, headers: { "content-type": "application/json" } },
      )
    },
  )
  const authorization = (await method.authorize({
    clientId: CLIENT_ID,
    clientSecret: invented("GOCSPX-", "test-client-secret"),
    access: "write",
    confirmWrite: true,
  })) as { url: string; callback: Promise<HostCredential> }
  const authorizationUrl = new URL(authorization.url)
  expect(authorizationUrl.searchParams.get("scope")).toBe(REQUESTED_WRITE.join(" "))
  const redirect = authorizationUrl.searchParams.get("redirect_uri")!
  const state = authorizationUrl.searchParams.get("state")!
  const answer = await fetch(`${redirect}/?state=${encodeURIComponent(state)}&code=${encodeURIComponent(code)}`)
  expect(answer.status).toBe(200)
  return await authorization.callback
}

const runtimeRecord = (id: string): RuntimeRecord => ({
  id,
  account: "work",
  backend: "colab",
  spec: { variant: "VARIANT_CPU", shape: "SHAPE_STANDARD", accelerator: "NONE" },
  createdAt: "2026-11-17T08:00:00.000Z",
  nonce: "0123456789abcdef0123456789abcdef",
  keep: ["/content/outputs/**"],
  lease: { releaseAfterIdleMinutes: 20, maxHours: 4 },
  state: "ready",
  tier: "SUBSCRIPTION_TIER_FREE",
  calibration: {
    hiddenPathsVisible: false,
    baselineConnections: {},
    probeKernel: { id: "probe", executionCount: 1, startMs: 1, rttMs: 1 },
    snippetVersion: "synthetic",
    at: "2026-11-17T08:00:10.000Z",
  },
})

describe("requested and confirmed rights, verified account and alias isolation", () => {
  test("the form requests the full rights, the provider returns a strict subset, and probe shows only confirmed rights", async () => {
    const raw = { access: "all", accounts: { work: { access: "write" }, personal: { access: "write" } } }
    const options = loadOptions(raw)
    const host = new FakeAuthHost()
    const http = new FakeHttp()
    const authOptions = { fetch: http.fetch, now: () => Date.now() }
    const workMethod = authMethodsFor(options, options.accounts.find((account) => account.alias === "work")!, "colab-work", "Colab (work)", host, authOptions)
    const personalMethod = authMethodsFor(options, options.accounts.find((account) => account.alias === "personal")!, "colab-personal", "Colab (personal)", host, authOptions)
    {
      for (const method of [workMethod, personalMethod]) {
        const access = method.method.form.find((field) => field.key === "access") as unknown as {
          options: readonly { value: string; description?: string }[]
        }
        expect(access.options.find((option) => option.value === "write")!.description).toContain(REQUESTED_WRITE.join(" "))
      }
      const workCredential = await completeSignIn(workMethod, http, "work")
      const personalCredential = await completeSignIn(personalMethod, http, "personal")
      host.credentials.set(workMethod.integrationID, workCredential)
      host.credentials.set(personalMethod.integrationID, personalCredential)

      const { deps } = fakeDeps({ options: raw })
      const auth = createAuth({
        options,
        clock: new FakeClock(new Date(NOW)),
        host,
        fetch: http.fetch,
        env: {},
        integrationIDs: new Map([
          ["work", workMethod.integrationID],
          ["personal", personalMethod.integrationID],
        ]),
      })
      const handlers = createHandlers({
        deps: { ...deps, auth },
        manifest,
        version,
        hostVersion: "2.6.7",
        profiles: options.accounts,
        problems: [],
        accountEvents: silentAccountEvents,
      })
      const harness = grantHarness({ access: "all", accounts: raw.accounts })
      await register(harness.ctx, manifest, handlers)
      const call = (method: string, input: Readonly<Record<string, unknown>>) =>
        harness.call(method, { sessionID: "s1", input, consumer: CONSUMER })

      const workProbe = (await call("probe", { account: "work", source: "runtimes" })) as {
        owner: { id: string; label: string }
        scopes: string[]
      }
      expect(workProbe.owner).toEqual({ id: "mailto:work@example.test", label: "work@example.test" })
      expect(workProbe.scopes).toEqual(GRANTED_SUBSET)
      expect(shortScopes(workProbe.scopes)).not.toContain("colaboratory")
      expect(shortScopes(workProbe.scopes)).toContain("drive.file")

      const personalProbe = (await call("probe", { account: "personal", source: "runtimes" })) as {
        owner: { id: string }
        scopes: string[]
      }
      expect(personalProbe.owner.id).toBe("mailto:personal@example.test")
      expect(personalProbe.scopes).toEqual([...REQUESTED_WRITE])

      const status = (await call("status", {})) as { accounts: { alias: string; state: string; owner?: { id: string } }[] }
      expect(status.accounts.map((entry) => [entry.alias, entry.state, entry.owner?.id])).toEqual([
        ["work", "ready", "mailto:work@example.test"],
        ["personal", "ready", "mailto:personal@example.test"],
      ])

      // The stored strict subset is enforced locally: the missing write scope never leaves the machine.
      const callsBefore = http.calls.length
      await expect(auth.token("work", [SCOPES.colaboratory], new AbortController().signal)).rejects.toMatchObject({
        code: "AUTH_SCOPE_MISSING",
      })
      expect(http.calls).toHaveLength(callsBefore)
      await expect(auth.token("work", [SCOPES.driveFile], new AbortController().signal)).resolves.toBe(
        invented("ya29.", "synthetic-work"),
      )

      // Sanitised neutral and alternate-brand screens show requested rights before connection, then granted rights and
      // the verified account alone, and fail closed when the account or its grant lapses.
      const presentation = JSON.parse(readFileSync(new URL("../../presentation.v1.json", import.meta.url), "utf8")) as Parameters<typeof connectionPage>[0]["presentation"]
      const descriptions = presentation.connection?.scopeDescriptions ?? {}
      const target = {
        host: "host:fixture",
        subject: "person:fixture",
        workspace: "workspace:fixture",
        provider: presentation.provider.id,
        alias: "work",
        attempt: "attempt:fixture",
      }
      for (const brand of [undefined, { name: "Example Host", accent: "#0f766e" }]) {
        const base = { presentation, stage: "review" as const, scopes: REQUESTED_WRITE, ...(brand ? { brand } : {}) }
        const review = connectionPage(base)
        for (const scope of REQUESTED_WRITE) expect(review).toContain(descriptions[scope])
        expect(connectionView(base).access.map((entry) => entry.scope)).toEqual(REQUESTED_WRITE)
        const connected = {
          ...base,
          stage: "connected" as const,
          target,
          account: "work@example.test",
          observation: { target, state: "ready" as const, grantedScopes: GRANTED_SUBSET },
        }
        const view = connectionView(connected)
        expect(view).toMatchObject({ stage: "connected", account: "work@example.test" })
        expect(view.access.map((entry) => entry.scope)).toEqual(GRANTED_SUBSET)
        const page = connectionPage(connected)
        for (const scope of GRANTED_SUBSET) expect(page).toContain(descriptions[scope])
        for (const denied of [SCOPES.colaboratory]) expect(page).not.toContain(descriptions[denied])
        expect(page).toContain("work@example.test")
        const wrongAccount = connectionView({
          ...base,
          stage: "connected",
          target,
          observation: { target: { ...target, subject: "person:other" }, state: "ready", grantedScopes: REQUESTED_WRITE },
        })
        expect(wrongAccount.stage).toBe("failed")
        expect(connectionPage({ ...base, stage: "connected", target, observation: { target: { ...target, subject: "person:other" }, state: "ready", grantedScopes: REQUESTED_WRITE } })).not.toContain("person:other")
        const expired = connectionView({
          ...base,
          stage: "connected",
          target,
          observation: { target, state: "needs_sign_in", grantedScopes: REQUESTED_WRITE },
        })
        expect(expired.stage).toBe("failed")
        expect(expired.access).toEqual([])
      }

      // A different signed-in account on the same alias cannot commit a plan made for the original account.
      const workspaceDir = temporary()
      writeFileSync(join(workspaceDir, "upload.txt"), "synthetic upload\n")
      const helper = fakeDeps({ options: raw, directory: workspaceDir })
      await helper.deps.ledger.putRuntime(runtimeRecord("oc-auth-isolation"))
      const isolatedHandlers = createHandlers({
        deps: { ...helper.deps, auth },
        manifest,
        version,
        hostVersion: "2.6.7",
        profiles: options.accounts,
        problems: [],
        accountEvents: silentAccountEvents,
      })
      const isolated = grantHarness({ access: "all", accounts: raw.accounts })
      await register(isolated.ctx, manifest, isolatedHandlers)
      const plan = (await isolated.call("plan_upload", {
        sessionID: "s1",
        input: { account: "work", runtime: "oc-auth-isolation", path: "upload.txt" },
        consumer: CONSUMER,
      })) as { planId: string }
      host.credentials.set(
        workMethod.integrationID,
        storedCredential({
          now: NOW,
          granted: GRANTED_SUBSET,
          email: "other@example.test",
          verified: true,
          accessToken: invented("ya29.", "synthetic-other"),
          refresh: "synthetic-refresh-other",
        }),
      )
      const switched = await isolated
        .call("upload", { sessionID: "s1", input: { planId: plan.planId }, consumer: CONSUMER })
        .catch((error: unknown) => error)
      expect(switched).toBeInstanceOf(DeclaredFailure)
      expect((switched as DeclaredFailure).data.code).toBe("ACCOUNT_MISMATCH")
      expect(helper.fakes.runtime.contents.size).toBe(0)

      // The original account plans again, then its credential disappears: the commit is refused and never falls
      // through to the sibling alias or writes anything.
      host.credentials.set(workMethod.integrationID, workCredential)
      const secondPlan = (await isolated.call("plan_upload", {
        sessionID: "s1",
        input: { account: "work", runtime: "oc-auth-isolation", path: "upload.txt" },
        consumer: CONSUMER,
      })) as { planId: string }
      host.credentials.delete(workMethod.integrationID)
      const expired = await isolated
        .call("upload", { sessionID: "s1", input: { planId: secondPlan.planId }, consumer: CONSUMER })
        .catch((error: unknown) => error)
      expect(expired).toBeInstanceOf(DeclaredFailure)
      expect((expired as DeclaredFailure).data.code).toBe("ACCOUNT_MISMATCH")
      expect(helper.fakes.runtime.contents.size).toBe(0)
      expect(host.credentials.get(personalMethod.integrationID)).toBeDefined()
    }
  })

  test("a refreshed strict subset replaces the displayed and enforced grant, and a refresh returning another account is refused", async () => {
    const raw = { access: "all", accounts: { work: { access: "write" }, personal: { access: "write" } } }
    const options = loadOptions(raw)
    const host = new FakeAuthHost()
    const http = new FakeHttp()
    const integrationIDs = new Map([
      ["work", "colab-work"],
      ["personal", "colab-personal"],
    ])
    host.credentials.set(
      "colab-work",
      storedCredential({
        now: NOW,
        expiresInMs: -1_000,
        granted: [...REQUESTED_WRITE],
        access: "write",
        email: "work@example.test",
        verified: true,
        accessToken: invented("ya29.", "synthetic-old-work"),
        refresh: "synthetic-refresh-work",
      }),
    )
    host.credentials.set(
      "colab-personal",
      storedCredential({
        now: NOW,
        granted: [...REQUESTED_WRITE],
        access: "write",
        email: "personal@example.test",
        verified: true,
        accessToken: invented("ya29.", "synthetic-personal"),
        refresh: "synthetic-refresh-personal",
      }),
    )
    let refreshBody: URLSearchParams | undefined
    http.route(
      (url) => url.host === "oauth2.googleapis.com" && url.pathname === "/token",
      (call) => {
        refreshBody = new URLSearchParams(call.body)
        return new Response(
          JSON.stringify(
            tokenResponse({
              access: invented("ya29.", "synthetic-refreshed-work"),
              refresh: "synthetic-refresh-work",
              expiresIn: 3600,
              scopes: [SCOPES.openid, SCOPES.email],
            }),
          ),
          { status: 200, headers: { "content-type": "application/json" } },
        )
      },
    )
    const auth = createAuth({ options, clock: new FakeClock(new Date(NOW)), host, fetch: http.fetch, env: {}, integrationIDs })
    await expect(auth.token("work", [SCOPES.colaboratoryReadonly], new AbortController().signal)).rejects.toMatchObject({
      code: "AUTH_SCOPE_MISSING",
    })
    expect(refreshBody?.get("grant_type")).toBe("refresh_token")
    await expect(auth.scopes("work")).resolves.toEqual([SCOPES.openid, SCOPES.email])
    await expect(auth.identity("work", new AbortController().signal)).resolves.toEqual({ email: "work@example.test", verified: true })
    // The sibling account remains on its own credential and its own grant.
    await expect(auth.token("personal", [SCOPES.colaboratory], new AbortController().signal)).resolves.toBe(invented("ya29.", "synthetic-personal"))
    expect(http.calls).toHaveLength(1)

    // Expire work and have the provider refuse the refresh: work is refused and never falls through to personal.
    host.credentials.set(
      "colab-work",
      storedCredential({
        now: NOW,
        expiresInMs: -1_000,
        granted: [...REQUESTED_WRITE],
        access: "write",
        email: "work@example.test",
        verified: true,
        accessToken: invented("ya29.", "synthetic-old-work"),
        refresh: "synthetic-refresh-work",
      }),
    )
    const expiredHttp = new FakeHttp()
    expiredHttp.route(
      (url) => url.host === "oauth2.googleapis.com" && url.pathname === "/token",
      () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400, headers: { "content-type": "application/json" } }),
    )
    const expired = createAuth({ options, clock: new FakeClock(new Date(NOW)), host, fetch: expiredHttp.fetch, env: {}, integrationIDs })
    const callsBefore = expiredHttp.calls.length
    await expect(expired.token("work", [SCOPES.colaboratoryReadonly], new AbortController().signal)).rejects.toMatchObject({
      code: "AUTH_REQUIRED",
    })
    expect(expiredHttp.calls).toHaveLength(callsBefore + 1)
    const refreshCall = expiredHttp.calls[0]
    expect(refreshCall?.headers["authorization"]).toBeUndefined()
    expect(refreshCall?.body).toContain("synthetic-refresh-work")
    expect(refreshCall?.body).not.toContain("synthetic-refresh-personal")
    expect(host.reports.some((report) => report.integrationID === "colab-work")).toBe(true)
    await expect(expired.token("personal", [SCOPES.colaboratory], new AbortController().signal)).resolves.toBe(invented("ya29.", "synthetic-personal"))

    // A refresh whose ID token names another account fails closed before any token is returned or cached.
    const otherHttp = new FakeHttp()
    otherHttp.route(
      (url) => url.host === "oauth2.googleapis.com" && url.pathname === "/token",
      () =>
        new Response(
          JSON.stringify(
            tokenResponse({
              access: invented("ya29.", "synthetic-substituted"),
              refresh: "synthetic-refresh-work",
              expiresIn: 3600,
              scopes: [...REQUESTED_WRITE],
              idToken: idToken({ email: "other@example.test", clientId: CLIENT_ID, now: NOW }),
            }),
          ),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    )
    const substituted = createAuth({ options, clock: new FakeClock(new Date(NOW)), host, fetch: otherHttp.fetch, env: {}, integrationIDs })
    const failure = await substituted.token("work", [SCOPES.colaboratoryReadonly], new AbortController().signal).catch((error: unknown) => error)
    expect(failure).toMatchObject({ refusal: { code: "ACCOUNT_MISMATCH" } })
    expect(otherHttp.calls).toHaveLength(1)
    expect(host.reports.every((report) => !report.message.includes("synthetic"))).toBe(true)
    await expect(auth.scopes("work")).resolves.toBeDefined()
  })

  test("a refresh id token naming a different account through the real handler returns ACCOUNT_MISMATCH and no token", async () => {
    const raw = { access: "all", accounts: { work: { access: "write" } } }
    const options = loadOptions(raw)
    const host = new FakeAuthHost()
    const http = new FakeHttp()
    host.credentials.set(
      "colab-work",
      storedCredential({
        now: NOW,
        expiresInMs: -1_000,
        granted: [...REQUESTED_WRITE],
        access: "write",
        email: "work@example.test",
        verified: true,
        refresh: "synthetic-refresh-work",
      }),
    )
    http.route(
      (url) => url.host === "oauth2.googleapis.com" && url.pathname === "/token",
      () =>
        new Response(
          JSON.stringify(
            tokenResponse({
              access: invented("ya29.", "synthetic-other"),
              refresh: "synthetic-refresh-work",
              expiresIn: 3600,
              scopes: [...REQUESTED_WRITE],
              idToken: idToken({ email: "other@example.test", clientId: CLIENT_ID, now: NOW }),
            }),
          ),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    )
    const auth = createAuth({ options, clock: new FakeClock(new Date(NOW)), host, fetch: http.fetch, env: {}, integrationIDs: new Map([["work", "colab-work"]]) })
    await expect(auth.token("work", [SCOPES.colaboratory], new AbortController().signal)).rejects.toMatchObject({
      refusal: { code: "ACCOUNT_MISMATCH" },
    })
    expect(http.calls).toHaveLength(1)
    // Identity presentation remains the original account; no changed identity was written anywhere.
    expect(readSignIn(host.credentials.get("colab-work")?.metadata)).toMatchObject({
      requestedScopes: REQUESTED_WRITE,
      grantedScopes: REQUESTED_WRITE,
      identity: { email: "work@example.test", verified: true },
    })
  })
  test("a rotated refresh stays bound to its host copy, shows the narrower grant and is discarded on replacement", async () => {
    const raw = { access: "all", accounts: { work: { access: "write" }, personal: { access: "write" } } }
    const options = loadOptions(raw)
    const host = new FakeAuthHost()
    const http = new FakeHttp()
    const integrationIDs = new Map([
      ["work", "colab-work"],
      ["personal", "colab-personal"],
    ])
    host.credentials.set(
      "colab-work",
      storedCredential({
        now: NOW,
        expiresInMs: -1_000,
        granted: [...REQUESTED_WRITE],
        access: "write",
        email: "work@example.test",
        verified: true,
        accessToken: invented("ya29.", "synthetic-old-work"),
        refresh: "synthetic-refresh-work",
      }),
    )
    http.route(
      (url) => url.host === "oauth2.googleapis.com" && url.pathname === "/token",
      () =>
        new Response(
          JSON.stringify(
            tokenResponse({
              access: invented("ya29.", "synthetic-rotated-work"),
              refresh: "synthetic-refresh-rotated",
              expiresIn: 3600,
              scopes: [SCOPES.openid, SCOPES.email],
            }),
          ),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    )
    const auth = createAuth({ options, clock: new FakeClock(new Date(NOW)), host, fetch: http.fetch, env: {}, integrationIDs })
    await expect(auth.token("work", [SCOPES.colaboratory], new AbortController().signal)).rejects.toMatchObject({
      code: "AUTH_SCOPE_MISSING",
    })
    expect(http.calls).toHaveLength(1)
    expect(new URLSearchParams(http.calls[0]?.body).get("refresh_token")).toBe("synthetic-refresh-work")
    await expect(auth.scopes("work")).resolves.toEqual([SCOPES.openid, SCOPES.email])
    await expect(auth.identity("work", new AbortController().signal)).resolves.toEqual({ email: "work@example.test", verified: true })
    // Reusing the cached rotated credential must not fall back to the old host refresh token.
    await expect(auth.token("work", [SCOPES.openid], new AbortController().signal)).resolves.toBe(invented("ya29.", "synthetic-rotated-work"))
    expect(http.calls).toHaveLength(1)

    // Replacing the host credential with another sign-in discards the cache bound to the old one.
    host.credentials.set(
      "colab-work",
      storedCredential({
        now: NOW,
        granted: [SCOPES.openid, SCOPES.driveFile],
        access: "write",
        email: "replacement@example.test",
        verified: true,
        accessToken: invented("ya29.", "synthetic-replacement"),
        refresh: "synthetic-refresh-replacement",
      }),
    )
    await expect(auth.scopes("work")).resolves.toEqual([SCOPES.openid, SCOPES.driveFile])
    await expect(auth.identity("work", new AbortController().signal)).resolves.toEqual({ email: "replacement@example.test", verified: true })
    await expect(auth.token("work", [SCOPES.driveFile], new AbortController().signal)).resolves.toBe(invented("ya29.", "synthetic-replacement"))
    expect(http.calls).toHaveLength(1)
  })

  test("an explicitly supplied invalid ID token is refused before caching, while an omitted ID token keeps the stored identity", async () => {
    const raw = { access: "all", accounts: { work: { access: "write" } } }
    const options = loadOptions(raw)
    const host = new FakeAuthHost()
    const http = new FakeHttp()
    const integrationIDs = new Map([["work", "colab-work"]])
    host.credentials.set(
      "colab-work",
      storedCredential({
        now: NOW,
        expiresInMs: -1_000,
        granted: [...REQUESTED_WRITE],
        access: "write",
        email: "work@example.test",
        verified: true,
        accessToken: invented("ya29.", "synthetic-old-work"),
        refresh: "synthetic-refresh-work",
      }),
    )
    let calls = 0
    http.route(
      (url) => url.host === "oauth2.googleapis.com" && url.pathname === "/token",
      () => {
        calls += 1
        if (calls === 1) {
          return new Response(
            JSON.stringify(
              tokenResponse({
                access: invented("ya29.", "synthetic-invalid"),
                refresh: "synthetic-refresh-work",
                expiresIn: 3600,
                scopes: [...REQUESTED_WRITE],
                idToken: idToken({ email: "work@example.test", clientId: "another-client", now: NOW }),
              }),
            ),
            { status: 200, headers: { "content-type": "application/json" } },
          )
        }
        return new Response(
          JSON.stringify(
            tokenResponse({
              access: invented("ya29.", "synthetic-good"),
              refresh: "synthetic-refresh-work",
              expiresIn: 3600,
              scopes: [SCOPES.openid, SCOPES.email],
            }),
          ),
          { status: 200, headers: { "content-type": "application/json" } },
        )
      },
    )
    const auth = createAuth({ options, clock: new FakeClock(new Date(NOW)), host, fetch: http.fetch, env: {}, integrationIDs })
    await expect(auth.token("work", [SCOPES.openid], new AbortController().signal)).rejects.toMatchObject({
      code: "AUTH_REQUIRED",
    })
    expect(http.calls).toHaveLength(1)
    // Nothing from the invalid response was cached: the host grant still shows until a valid refresh succeeds.
    await expect(auth.scopes("work")).resolves.toEqual([...REQUESTED_WRITE])
    await expect(auth.token("work", [SCOPES.openid], new AbortController().signal)).resolves.toBe(invented("ya29.", "synthetic-good"))
    expect(http.calls).toHaveLength(2)
    await expect(auth.scopes("work")).resolves.toEqual([SCOPES.openid, SCOPES.email])
    await expect(auth.identity("work", new AbortController().signal)).resolves.toEqual({ email: "work@example.test", verified: true })
  })

  test("empty, null and non-string supplied ID tokens are refused rather than omitted", async () => {
    const raw = { access: "all", accounts: { work: { access: "write" } } }
    const options = loadOptions(raw)
    for (const supplied of ["", null, 0, false, {}]) {
      const host = new FakeAuthHost()
      const http = new FakeHttp()
      const integrationIDs = new Map([["work", "colab-work"]])
      host.credentials.set(
        "colab-work",
        storedCredential({
          now: NOW,
          expiresInMs: -1_000,
          granted: [...REQUESTED_WRITE],
          access: "write",
          email: "work@example.test",
          verified: true,
          accessToken: invented("ya29.", "synthetic-old-work"),
          refresh: "synthetic-refresh-work",
        }),
      )
      http.route(
        (url) => url.host === "oauth2.googleapis.com" && url.pathname === "/token",
        () =>
          new Response(
            JSON.stringify({
              ...tokenResponse({
                access: invented("ya29.", "synthetic-bad"),
                refresh: "synthetic-refresh-work",
                expiresIn: 3600,
                scopes: REQUESTED_WRITE,
              }),
              id_token: supplied,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      )
      const auth = createAuth({ options, clock: new FakeClock(new Date(NOW)), host, fetch: http.fetch, env: {}, integrationIDs })
      await expect(auth.token("work", [SCOPES.openid], new AbortController().signal)).rejects.toMatchObject({
        code: "AUTH_REQUIRED",
      })
      expect(http.calls).toHaveLength(1)
      await expect(auth.scopes("work")).resolves.toEqual([...REQUESTED_WRITE])
    }
  })

  test("a transient refresh failure keeps the rotated narrower grant, refuses expired access and retries with the rotated token", async () => {
    const raw = { access: "all", accounts: { work: { access: "write" } } }
    const options = loadOptions(raw)
    const host = new FakeAuthHost()
    const http = new FakeHttp()
    const clock = new FakeClock(new Date(NOW))
    const integrationIDs = new Map([["work", "colab-work"]])
    host.credentials.set(
      "colab-work",
      storedCredential({
        now: NOW,
        expiresInMs: -1_000,
        granted: [...REQUESTED_WRITE],
        access: "write",
        email: "work@example.test",
        verified: true,
        accessToken: invented("ya29.", "synthetic-old-work"),
        refresh: "synthetic-refresh-work",
      }),
    )
    const refreshTokens: (string | null)[] = []
    let calls = 0
    http.route(
      (url) => url.host === "oauth2.googleapis.com" && url.pathname === "/token",
      (call) => {
        calls += 1
        refreshTokens.push(new URLSearchParams(call.body).get("refresh_token"))
        if (calls === 1) {
          return new Response(
            JSON.stringify(
              tokenResponse({
                access: invented("ya29.", "synthetic-rotated-one"),
                refresh: "synthetic-refresh-rotated",
                expiresIn: 60,
                scopes: [SCOPES.openid, SCOPES.email],
              }),
            ),
            { status: 200, headers: { "content-type": "application/json" } },
          )
        }
        if (calls === 2) return new Response(JSON.stringify({ error: "unavailable" }), { status: 503, headers: { "content-type": "application/json" } })
        return new Response(
          JSON.stringify(
            tokenResponse({
              access: invented("ya29.", "synthetic-rotated-two"),
              refresh: "synthetic-refresh-rotated-two",
              expiresIn: 3600,
              scopes: [SCOPES.openid, SCOPES.email],
            }),
          ),
          { status: 200, headers: { "content-type": "application/json" } },
        )
      },
    )
    const auth = createAuth({ options, clock, host, fetch: http.fetch, env: {}, integrationIDs })
    await expect(auth.token("work", [SCOPES.colaboratory], new AbortController().signal)).rejects.toMatchObject({
      code: "AUTH_SCOPE_MISSING",
    })
    await expect(auth.scopes("work")).resolves.toEqual([SCOPES.openid, SCOPES.email])
    clock.advance(35_000)
    await expect(auth.token("work", [SCOPES.openid], new AbortController().signal)).rejects.toMatchObject({
      code: "UNAVAILABLE",
    })
    // The narrower grant is still displayed and the expired rotated access was never returned.
    await expect(auth.scopes("work")).resolves.toEqual([SCOPES.openid, SCOPES.email])
    expect(refreshTokens).toEqual(["synthetic-refresh-work", "synthetic-refresh-rotated"])
    await expect(auth.token("work", [SCOPES.openid], new AbortController().signal)).resolves.toBe(invented("ya29.", "synthetic-rotated-two"))
    expect(refreshTokens).toEqual(["synthetic-refresh-work", "synthetic-refresh-rotated", "synthetic-refresh-rotated"])
    await expect(auth.scopes("work")).resolves.toEqual([SCOPES.openid, SCOPES.email])
  })

})
