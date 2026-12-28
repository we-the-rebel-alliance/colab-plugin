import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, test } from "vitest"
import type { AccountTelemetry } from "@we-the-rebel-alliance/plugin-contract/accounts"
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import { accountsFor } from "../../src/accounts.js"
import { PLAN_ACTION_NAMES } from "../../src/domain/actions.js"
import { ColabError } from "../../src/domain/errors.js"
import { changedCapability } from "../../src/handlers/changed.js"
import { createHandlers } from "../../src/handlers/index.js"
import { manifest, version } from "../../src/manifest.js"
import { googleOwner } from "../../src/provider/owner.js"
import { resolveAccount } from "../../src/options.js"
import { fakeDeps } from "../fakes/index.js"
import { recordingAccountEvents, silentAccountEvents } from "../support/account-events.js"

const directory = mkdtempSync(join(tmpdir(), "colab-handlers-"))
afterAll(() => rmSync(directory, { recursive: true, force: true }))

const call = (account: string, events: { name: string; data: unknown }[] = [], plan?: unknown): MethodCall =>
  ({
    sessionID: "ses_handlers",
    agent: "build",
    messageID: "msg_handlers",
    id: "call_handlers",
    signal: new AbortController().signal,
    progress: async () => undefined,
    account,
    bus: {
      emit: async (name: string, data: unknown) => {
        events.push({ name, data })
        return { ok: true }
      },
    },
    access: { rules: [] },
    unguardedAgents: async () => ({ ok: true, agents: [] }),
    door: "rpc",
    traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
    tracestate: "colab=test",
    ...(plan === undefined ? {} : { plan }),
  }) as unknown as MethodCall

const table = (accountEvents: AccountTelemetry = silentAccountEvents) => {
  const raw = { access: "all", accounts: { work: { access: "write" } } }
  const { deps, fakes } = fakeDeps({ options: raw, directory })
  fakes.auth.grants.set("work", ["https://www.googleapis.com/auth/colaboratory"])
  const handlers = createHandlers({ deps, manifest, version, hostVersion: "2.6.7", profiles: accountsFor(manifest, raw), problems: [], accountEvents })
  return { handlers, fakes, deps }
}

describe("local notebook handlers", () => {
  test("edit creates a notebook, notebook reads it and find lists it", async () => {
    const { handlers } = table()
    const planned = (await handlers.plan_edit!.run({ path: "note.ipynb", ops: [{ op: "create", cells: [] }] }, call("work"))) as Record<string, unknown>
    const edited = (await handlers.edit!.run({}, call("work", [], planned))) as Record<string, unknown>
    expect(edited).toMatchObject({ state: "ok", path: expect.stringContaining("note.ipynb"), cells: 0 })
    const read = (await handlers.notebook!.run({ notebook: { path: "note.ipynb" } }, call("work"))) as Record<string, unknown>
    expect(read).toMatchObject({ state: "ok", nbformat: "4.5", cells: [] })
    const found = (await handlers.find!.run({ where: "workspace", pattern: "*.ipynb" }, call("work"))) as Record<string, unknown>
    expect((found.notebooks as { path?: string }[]).some((item) => item.path?.endsWith("note.ipynb"))).toBe(true)
  })

  test("a write on a read account is refused before the file is touched", async () => {
    const raw = { access: "all", accounts: { work: { access: "read" } } }
    const { deps } = fakeDeps({ options: raw, directory })
    const handlers = createHandlers({ deps, manifest, version, hostVersion: "2.6.7", profiles: accountsFor(manifest, raw), problems: [], accountEvents: silentAccountEvents })
    // The preview itself makes no change, and a read account makes no change at all, so it is refused there.
    await expect(handlers.plan_edit!.run({ path: "blocked.ipynb", ops: [{ op: "create", cells: [] }] }, call("work"))).rejects.toMatchObject({
      refusal: { code: "PERMISSION_DENIED" },
    })
  })
})

describe("status, probe and usage", () => {
  test("status is the contract's exact answer", async () => {
    const { handlers } = table()
    const answer = (await handlers.status!.run({}, call("default"))) as Record<string, unknown>
    expect(Object.keys(answer).sort()).toEqual(["accounts", "host", "name", "nextStep", "state", "unguardedAgents", "version"])
    expect(answer).toMatchObject({ name: "colab", version: "0.0.0-beta.6", state: "ready", unguardedAgents: [], nextStep: null })
    expect(answer.accounts).toEqual([expect.objectContaining({ alias: "work", state: "ready" })])
  })

  test("status and probe name the sign-in command, and a headless account's own next step", async () => {
    const answers = async (work: Record<string, unknown>) => {
      const raw = { access: "all", accounts: { work } }
      const { deps } = fakeDeps({ options: raw, directory })
      const handlers = createHandlers({ deps, manifest, version, hostVersion: "2.6.7", profiles: accountsFor(manifest, raw), problems: [], accountEvents: silentAccountEvents })
      const probe = await handlers.probe!.run({ source: "runtimes" }, call("work")).catch((error: unknown) => error as { refusal?: { next?: string } })
      return { status: (await handlers.status!.run({}, call("work"))) as Record<string, unknown>, probe: (probe as { refusal?: { next?: string } }).refusal?.next }
    }
    const command = expect.stringContaining("opencode mcp auth colab-work")
    expect(await answers({})).toMatchObject({ status: { state: "needs_sign_in", nextStep: command }, probe: command })
    const enterprise = { backend: "enterprise", project: "example-project", region: "us-central1" }
    const variable = "Set COLAB_TEST_UNSET_TOKEN to a current access token."
    expect(await answers({ ...enterprise, mode: "token", tokenEnv: "COLAB_TEST_UNSET_TOKEN" })).toMatchObject({ status: { state: "needs_sign_in", nextStep: variable }, probe: variable })
    const adc = await answers({ ...enterprise, mode: "adc" })
    expect(adc.status).toMatchObject({ state: "needs_sign_in", nextStep: expect.stringContaining("gcloud auth application-default login") })
  })

  test("status gives every account state to the account event recorder", async () => {
    const accountEvents = recordingAccountEvents()
    const { handlers } = table(accountEvents)
    await handlers.status!.run({}, call("default"))
    expect(accountEvents.lists).toHaveLength(1)
    expect(accountEvents.lists[0]).toEqual([expect.objectContaining({ alias: "work", state: "ready" })])
    // The account event continues the call's trace rather than starting a root one.
    expect(accountEvents.traces[0]).toEqual({
      traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
      tracestate: "colab=test",
    })
  })

  test("status, probe and events_list report the same account owner for runs and runtimes", async () => {
    const { handlers } = table()
    const status = (await handlers.status!.run({}, call("default"))) as { accounts: readonly { alias: string; owner?: { id: string } }[] }
    const statusOwner = status.accounts.find((account) => account.alias === "work")?.owner
    expect(statusOwner?.id).toMatch(/^(mailto:|colab:account:)/)
    const runs = (await handlers.probe!.run({ source: "runs" }, call("work"))) as Record<string, unknown>
    expect(runs).toMatchObject({ source: "runs", account: "work", trust: "untrusted" })
    expect((runs.owner as { id: string }).id).toBe(statusOwner?.id)
    const page = (await handlers.events_list!.run({ source: "runs" }, call("work"))) as Record<string, unknown>
    expect((page.owner as { id: string }).id).toBe(statusOwner?.id)
    const runtimes = (await handlers.probe!.run({ source: "runtimes" }, call("work"))) as Record<string, unknown>
    expect(runtimes).toMatchObject({ source: "runtimes", account: "work", trust: "untrusted" })
    expect((runtimes.owner as { id: string }).id).toBe(statusOwner?.id)
  })

  test("status, probe and events_list share the same verified email owner and token synthetic owner", async () => {
    const interactiveRaw = { access: "all", accounts: { work: { access: "write" } } }
    const interactive = fakeDeps({ options: interactiveRaw, directory })
    interactive.fakes.auth.grants.set("work", ["https://www.googleapis.com/auth/colaboratory"])
    interactive.fakes.auth.emails.set("work", "alice@example.test")
    const interactiveHandlers = createHandlers({ deps: interactive.deps, manifest, version, hostVersion: "2.6.7", profiles: accountsFor(manifest, interactiveRaw), problems: [], accountEvents: silentAccountEvents })
    const iStatus = (await interactiveHandlers.status!.run({}, call("default"))) as { accounts: readonly { alias: string; owner?: { id: string; label: string } }[] }
    const iRunsProbe = (await interactiveHandlers.probe!.run({ source: "runs" }, call("work"))) as { owner: { id: string; label: string } }
    const iRuntimesProbe = (await interactiveHandlers.probe!.run({ source: "runtimes" }, call("work"))) as { owner: { id: string; label: string } }
    const iPage = (await interactiveHandlers.events_list!.run({ source: "runs" }, call("work"))) as { owner: { id: string; label: string } }
    expect(iStatus.accounts[0]?.owner?.id).toBe("mailto:alice@example.test")
    expect(iRunsProbe.owner).toEqual(iStatus.accounts[0]?.owner)
    expect(iRuntimesProbe.owner).toEqual(iStatus.accounts[0]?.owner)
    expect(iPage.owner).toEqual(iStatus.accounts[0]?.owner)

    const prevVar = process.env.COLAB_OWNER_PARITY_TEST_VAR
    process.env.COLAB_OWNER_PARITY_TEST_VAR = "synthetic-value-for-test"
    try {
      const tokenRaw = { access: "all", accounts: { work: { mode: "token", tokenEnv: "COLAB_OWNER_PARITY_TEST_VAR" } } }
      const tokenDeps = fakeDeps({ options: tokenRaw, directory })
      const baseAuth = tokenDeps.deps.auth
      const envCheckedDeps = {
        ...tokenDeps.deps,
        auth: {
          ...baseAuth,
          async token(account: string) {
            const value = process.env.COLAB_OWNER_PARITY_TEST_VAR
            if (!value || value.trim() === "") throw new ColabError("AUTH_REQUIRED", `The variable for ${account} is empty.`)
            return value.trim()
          },
        },
      }
      const tokenHandlers = createHandlers({ deps: envCheckedDeps, manifest, version, hostVersion: "2.6.7", profiles: accountsFor(manifest, tokenRaw), problems: [], accountEvents: silentAccountEvents })
      const tStatus = (await tokenHandlers.status!.run({}, call("default"))) as { accounts: readonly { alias: string; owner?: { id: string; label: string } }[] }
      const tRunsProbe = (await tokenHandlers.probe!.run({ source: "runs" }, call("work"))) as { owner: { id: string; label: string } }
      const tRuntimesProbe = (await tokenHandlers.probe!.run({ source: "runtimes" }, call("work"))) as { owner: { id: string; label: string } }
      const tPage = (await tokenHandlers.events_list!.run({ source: "runs" }, call("work"))) as { owner: { id: string; label: string } }
      expect(tStatus.accounts[0]?.owner?.id).toBe("colab:account:work")
      expect(tRunsProbe.owner).toEqual(tStatus.accounts[0]?.owner)
      expect(tRuntimesProbe.owner).toEqual(tStatus.accounts[0]?.owner)
      expect(tPage.owner).toEqual(tStatus.accounts[0]?.owner)
    } finally {
      if (prevVar === undefined) delete process.env.COLAB_OWNER_PARITY_TEST_VAR
      else process.env.COLAB_OWNER_PARITY_TEST_VAR = prevVar
    }

    const unsignedRaw = { access: "all", accounts: { work: { access: "write" } } }
    const unsignedDeps = fakeDeps({ options: unsignedRaw, directory })
    const unsignedHandlers = createHandlers({ deps: unsignedDeps.deps, manifest, version, hostVersion: "2.6.7", profiles: accountsFor(manifest, unsignedRaw), problems: [], accountEvents: silentAccountEvents })
    await expect(unsignedHandlers.probe!.run({ source: "runs" }, call("work"))).rejects.toMatchObject({ refusal: { code: "NEEDS_SIGN_IN" } })
    await expect(unsignedHandlers.events_list!.run({ source: "runs" }, call("work"))).rejects.toMatchObject({ refusal: { code: "NEEDS_SIGN_IN" } })

    const adcRaw = { access: "all", accounts: { work: { backend: "enterprise", mode: "adc", project: "example-project", region: "us-central1" } } }
    const adcDeps = fakeDeps({ options: adcRaw, directory })
    const adcHandlers = createHandlers({ deps: adcDeps.deps, manifest, version, hostVersion: "2.6.7", profiles: accountsFor(manifest, adcRaw), problems: [], accountEvents: silentAccountEvents })
    const adcStatusMissing = (await adcHandlers.status!.run({}, call("default"))) as { accounts: readonly { state: string }[] }
    expect(adcStatusMissing.accounts[0]?.state).toBe("needs_sign_in")
    const adcRunsAnon = (await adcHandlers.probe!.run({ source: "runs" }, call("work"))) as { owner: { id: string; label: string } }
    const adcRuntimesAnon = (await adcHandlers.probe!.run({ source: "runtimes" }, call("work"))) as { owner: { id: string; label: string } }
    const adcPageAnon = (await adcHandlers.events_list!.run({ source: "runs" }, call("work"))) as { owner: { id: string; label: string } }
    expect(adcRunsAnon.owner.id).toBe("colab:account:work")
    expect(adcRuntimesAnon.owner).toEqual(adcRunsAnon.owner)
    expect(adcPageAnon.owner).toEqual(adcRunsAnon.owner)

    adcDeps.fakes.auth.emails.set("work", "runner@example.test")
    const adcStatusReady = (await adcHandlers.status!.run({}, call("default"))) as { accounts: readonly { state: string; owner?: { id: string; label: string } }[] }
    const adcRunsProbe = (await adcHandlers.probe!.run({ source: "runs" }, call("work"))) as { owner: { id: string; label: string } }
    const adcRuntimesProbe = (await adcHandlers.probe!.run({ source: "runtimes" }, call("work"))) as { owner: { id: string; label: string } }
    const adcPage = (await adcHandlers.events_list!.run({ source: "runs" }, call("work"))) as { owner: { id: string; label: string } }
    expect(adcStatusReady.accounts[0]?.state).toBe("ready")
    expect(adcStatusReady.accounts[0]?.owner?.id).toBe("mailto:runner@example.test")
    expect(adcRunsProbe.owner).toEqual(adcStatusReady.accounts[0]?.owner)
    expect(adcRuntimesProbe.owner).toEqual(adcStatusReady.accounts[0]?.owner)
    expect(adcPage.owner).toEqual(adcStatusReady.accounts[0]?.owner)
  })

  test("googleOwner and status propagate CANCELLED, AbortError, AUTH_REQUIRED and PROJECT_REQUIRED", async () => {
    const tokenRaw = { access: "all", accounts: { work: { backend: "enterprise", mode: "token", tokenEnv: "COLAB_TEST_UNSET" } } }
    const tokenBase = fakeDeps({ options: tokenRaw, directory })
    const tokenAccount = resolveAccount(tokenBase.deps.options, "work")
    const projectAuth = {
      async token() {
        throw new ColabError("PROJECT_REQUIRED", "missing project")
      },
      async identity() {
        return undefined
      },
      async scopes() {
        return []
      },
    }
    await expect(googleOwner({ auth: projectAuth }, tokenAccount, new AbortController().signal)).rejects.toMatchObject({ code: "PROJECT_REQUIRED" })
    const projectHandlers = createHandlers({ deps: { ...tokenBase.deps, auth: projectAuth }, manifest, version, hostVersion: "2.6.7", profiles: accountsFor(manifest, tokenRaw), problems: [], accountEvents: silentAccountEvents })
    const projectStatus = (await projectHandlers.status!.run({}, call("default"))) as { accounts: readonly { state: string }[] }
    expect(projectStatus.accounts[0]?.state).toBe("error")

    const authRequiredToken = {
      ...projectAuth,
      async token() {
        throw new ColabError("AUTH_REQUIRED", "missing env")
      },
    }
    await expect(googleOwner({ auth: authRequiredToken }, tokenAccount, new AbortController().signal)).rejects.toMatchObject({ refusal: { code: "NEEDS_SIGN_IN" } })

    const cancelledTokenAuth = {
      ...projectAuth,
      async token() {
        throw new ColabError("CANCELLED", "aborted")
      },
    }
    await expect(googleOwner({ auth: cancelledTokenAuth }, tokenAccount, new AbortController().signal)).rejects.toMatchObject({ code: "CANCELLED" })

    const abortErr = Object.assign(new Error("aborted"), { name: "AbortError" })
    const abortTokenAuth = {
      ...projectAuth,
      async token() {
        throw abortErr
      },
    }
    await expect(googleOwner({ auth: abortTokenAuth }, tokenAccount, new AbortController().signal)).rejects.toBe(abortErr)

    const interactiveRaw = { access: "all", accounts: { work: { access: "write" } } }
    const interactiveAccount = resolveAccount(fakeDeps({ options: interactiveRaw, directory }).deps.options, "work")
    const preAborted = new AbortController()
    preAborted.abort()
    let scopesCalled = false
    const preAbortedAuth = {
      async token() {
        return "unused"
      },
      async identity() {
        return undefined
      },
      async scopes() {
        scopesCalled = true
        return []
      },
    }
    await expect(googleOwner({ auth: preAbortedAuth }, interactiveAccount, preAborted.signal)).rejects.toMatchObject({ code: "CANCELLED" })
    expect(scopesCalled).toBe(false)

    const cancelledIdentityAuth = {
      async token() {
        return "unused"
      },
      async identity() {
        throw new ColabError("CANCELLED", "aborted")
      },
      async scopes() {
        return ["https://www.googleapis.com/auth/colaboratory"]
      },
    }
    await expect(googleOwner({ auth: cancelledIdentityAuth }, interactiveAccount, new AbortController().signal)).rejects.toMatchObject({ code: "CANCELLED" })

    const authRequiredIdentityAuth = {
      ...cancelledIdentityAuth,
      async identity() {
        throw new ColabError("AUTH_REQUIRED", "reauth")
      },
    }
    await expect(googleOwner({ auth: authRequiredIdentityAuth }, interactiveAccount, new AbortController().signal)).rejects.toMatchObject({ code: "AUTH_REQUIRED" })

    const adcRaw = { access: "all", accounts: { work: { backend: "enterprise", mode: "adc", project: "example-project", region: "us-central1" } } }
    const adcBase = fakeDeps({ options: adcRaw, directory })
    const adcCancelHandlers = createHandlers({ deps: { ...adcBase.deps, auth: cancelledIdentityAuth }, manifest, version, hostVersion: "2.6.7", profiles: accountsFor(manifest, adcRaw), problems: [], accountEvents: silentAccountEvents })
    const adcCancelStatus = (await adcCancelHandlers.status!.run({}, call("default"))) as { accounts: readonly { state: string }[] }
    expect(adcCancelStatus.accounts[0]?.state).toBe("error")

    const adcAuthReqHandlers = createHandlers({ deps: { ...adcBase.deps, auth: authRequiredIdentityAuth }, manifest, version, hostVersion: "2.6.7", profiles: accountsFor(manifest, adcRaw), problems: [], accountEvents: silentAccountEvents })
    const adcAuthReqStatus = (await adcAuthReqHandlers.status!.run({}, call("default"))) as { accounts: readonly { state: string }[] }
    expect(adcAuthReqStatus.accounts[0]?.state).toBe("needs_sign_in")
  })

  test("usage is the rich product status", async () => {
    const { handlers } = table()
    const answer = (await handlers.usage!.run({}, call("work"))) as Record<string, unknown>
    expect(answer).toMatchObject({ state: "ok", automation: expect.any(String) })
    expect(Array.isArray(answer.accounts)).toBe(true)
    expect(Array.isArray(answer.runtimes)).toBe(true)
    expect(Array.isArray(answer.cleanup)).toBe(true)
  })
})

describe("changed after every change (contract §4.7)", () => {
  test("edit nudges the notebook area with the account and the action", async () => {
    const { handlers } = table()
    const events: { name: string; data: unknown }[] = []
    const planned = (await handlers.plan_edit!.run({ path: "bus.ipynb", ops: [{ op: "create", cells: [] }] }, call("work", events))) as Record<string, unknown>
    const edited = (await handlers.edit!.run({}, call("work", events, planned))) as Record<string, unknown>
    expect(edited).toMatchObject({ state: "ok" })
    expect(events).toEqual([{ name: "changed", data: { capability: "colab.notebooks", account: "work", reason: "edit" } }])
  })

  test("cleanup nudges the runtime area even when it releases nothing", async () => {
    const { handlers } = table()
    const events: { name: string; data: unknown }[] = []
    const planned = (await handlers.plan_cleanup!.run({}, call("work", events))) as Record<string, unknown>
    await handlers.cleanup!.run({}, call("work", events, planned))
    expect(events).toEqual([{ name: "changed", data: { capability: "colab.runtimes", account: "work", reason: "cleanup" } }])
  })

  test("every non-read method and every plan action has one of the five areas", () => {
    const methods = {
      edit: "colab.notebooks",
      run: "colab.runs",
      cancel: "colab.runs",
      upload: "colab.runtimes",
      download: "colab.files",
      pause: "colab.schedules",
      cleanup: "colab.runtimes",
    } as const
    for (const [method, capability] of Object.entries(methods)) expect(changedCapability(method), method).toBe(capability)
    for (const action of PLAN_ACTION_NAMES) {
      const capability = changedCapability(action)
      expect(capability, action).toMatch(/^colab\.[a-z][a-z0-9-]*$/)
      if (action.startsWith("runtime.")) expect(capability, action).toBe("colab.runtimes")
      if (action.startsWith("job.")) expect(capability, action).toBe("colab.runs")
      if (action.startsWith("schedule.")) expect(capability, action).toBe("colab.schedules")
      if (action.startsWith("drive.")) expect(capability, action).toBe("colab.notebooks")
    }
    // The manifest's non-read methods are the mapped ones plus the two plan commits (excluding admin dynamic-account methods).
    const changing = Object.entries(manifest.methods)
      .filter(([name, item]) => item.class !== "read" && name !== "accounts_add" && name !== "accounts_remove")
      .map(([name]) => name)
    expect(changing.sort()).toEqual([...Object.keys(methods), "delete", "write"].sort())
    expect(() => changedCapability("status")).toThrow("no capability")
  })
})
