/**
 * A synthetic Agent Platform MCP account alias with a local fake notebook runtime: the account keeps its own alias and
 * MCP server name, upload, run and cancel reach the fake runtime under that alias, a wrong alias is refused, and a
 * changed local file refuses an upload plan. Nothing here reaches Google, a real runtime or the network.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { accountName } from "@we-the-rebel-alliance/plugin-contract/accounts"
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import { accountsFor } from "../../src/accounts.js"
import { createHandlers } from "../../src/handlers/index.js"
import { manifest, version } from "../../src/manifest.js"
import { resetLiveRuns } from "../../src/provider/execution/runs.js"
import { fakeDeps } from "../fakes/index.js"
import { createRuntimeFixture } from "../fakes/runtime-env.js"
import { silentAccountEvents } from "../support/account-events.js"
import { runTool } from "../support/methods.js"

const made: string[] = []
afterEach(async () => {
  resetLiveRuns()
  for (const directory of made.splice(0)) await rm(directory, { recursive: true, force: true })
})

const call = (account = "work") => ({ sessionID: "ses_mcp_runtime", agent: "build", messageID: "msg_mcp_runtime", id: "call_mcp_runtime", signal: new AbortController().signal, account })

const methodCall = (plan?: unknown): MethodCall =>
  ({
    ...call("work"),
    progress: async () => undefined,
    bus: { name: "colab", emit: async () => ({ ok: true as const }) },
    access: { rules: [] },
    unguardedAgents: async () => ({ ok: true, agents: [] }),
    door: "rpc",
    ...(plan === undefined ? {} : { plan }),
  }) as unknown as MethodCall

async function world() {
  const directory = await mkdtemp(join(tmpdir(), "colab-mcp-runtime-"))
  made.push(directory)
  const options = { access: "all", accounts: { work: { access: "write" }, personal: { access: "write" } } }
  const fixture = await createRuntimeFixture({ options })
  fixture.auth.grants.set("work", ["https://www.googleapis.com/auth/colaboratory", "https://www.googleapis.com/auth/colaboratory.readonly"])
  fixture.auth.emails.set("work", "worker@example.test")
  const record = await fixture.own("oc-mcp-work", { account: "work" })
  const calibration = await fixture.ports.check.calibrate({ account: "work", runtimeId: record.id }, record.nonce, new AbortController().signal)
  await fixture.ledger.putRuntime({ ...record, calibration })
  const base = fakeDeps({ options, directory })
  const deps = {
    ...base.deps,
    options: fixture.options,
    directory,
    clock: fixture.clock,
    auth: fixture.auth,
    ledger: fixture.ledger,
    colab: fixture.ports.colab,
    runtime: fixture.ports.runtime,
    check: fixture.ports.check,
  }
  const profiles = accountsFor(manifest, options)
  const handlers = createHandlers({ deps, manifest, version, hostVersion: "2.6.7", profiles, problems: [], accountEvents: silentAccountEvents })
  return { directory, fixture, record, deps, handlers, profiles }
}

describe("a synthetic MCP account and notebook runtime", () => {
  it("names the alias's MCP server and uses only that alias for upload, run and cancel", async () => {
    const { directory, fixture, record, deps, profiles } = await world()
    expect(accountName(manifest.plugin.name, "work")).toBe("colab-work")
    expect(accountName(manifest.plugin.name, "personal")).toBe("colab-personal")
    expect(profiles.map((profile) => profile.alias)).toEqual(["work", "personal"])
    await writeFile(join(directory, "data.csv"), "a,b\n1,2\n")

    const wrong = await runTool("upload", { account: "personal", runtime: record.id, path: "data.csv" }, call("personal"), { deps })
    expect(wrong).toMatchObject({ state: "refused", error: "INPUT_INVALID" })
    expect(fixture.auth.calls.some((entry) => entry.method === "token" && entry.args[0] === "personal")).toBe(false)

    const uploaded = await runTool("upload", { account: "work", runtime: record.id, path: "data.csv" }, call(), { deps })
    expect(uploaded).toMatchObject({ state: "ok", runtime: record.id, to: "/content/data.csv", bytes: 8 })
    const stored = [...fixture.jupyter.contents.entries()].find(([path]) => path.endsWith("data.csv"))
    expect(stored, "the upload is on the fake runtime").toBeDefined()
    expect(Buffer.from(stored![1]).toString()).toBe("a,b\n1,2\n")

    const ran = await runTool("run", { account: "work", runtime: record.id, code: "print('from work')", session: "work-session", wait: 10 }, call(), { deps })
    expect(ran).toMatchObject({ state: "ok", runtime: record.id })
    expect(fixture.jupyter.executed.some((entry) => entry.code === "print('from work')")).toBe(true)
    const runs = await fixture.ledger.listRuns({ account: "work" })
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({ account: "work", state: "ok", runtime: record.id })
    const finished = runs[0]!

    // A run record that is still running on the same session: cancel reaches the kernel over the synthetic proxy.
    await fixture.ledger.putRun({ ...finished, state: "running", endedAt: undefined, errorCode: undefined })
    const cancelled = await runTool("cancel", { account: "work", runId: finished.runId }, call(), { deps })
    expect(cancelled).toMatchObject({ state: "ok", runId: finished.runId, action: "interrupted" })
    expect(fixture.jupyter.interrupts.length).toBeGreaterThan(0)
    expect((await fixture.ledger.getRun(finished.runId))?.state).toBe("cancelled")
    expect(fixture.auth.calls.some((entry) => entry.method === "token" && entry.args[0] === "work")).toBe(true)
    expect(fixture.api.requests.some((entry) => entry.authorization === "Bearer fake-token-work")).toBe(true)
  })

  it("refuses an upload whose local file changed after its preview", async () => {
    const { directory, fixture, record, handlers } = await world()
    await writeFile(join(directory, "change.txt"), "before\n")
    const planned = (await handlers.plan_upload!.run({ runtime: record.id, path: "change.txt" }, methodCall())) as Record<string, unknown>
    expect(planned.method).toBe("upload")
    await writeFile(join(directory, "change.txt"), "after\n")
    const refused = (await handlers.upload!.run({ planId: "minted-by-the-register" }, methodCall(planned)).catch((error: unknown) => error)) as { refusal?: { code?: string } }
    expect(refused.refusal?.code).toBe("PLAN_INVALID")
    expect([...fixture.jupyter.contents.keys()].some((path) => path.endsWith("change.txt"))).toBe(false)
  })
})
